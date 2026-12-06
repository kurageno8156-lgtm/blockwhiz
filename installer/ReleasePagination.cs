using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Globalization;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace CraftMateRelease
{
    internal sealed class ReleasePageResponse
    {
        public readonly string Json;
        public readonly string LinkHeader;

        public ReleasePageResponse(string json, string linkHeader)
        {
            Json = json;
            LinkHeader = linkHeader;
        }
    }

    // Shared by Setup and Updater. Paging is bounded and fails closed if a
    // stable candidate might exist beyond the inspected pages.
    internal static class ReleasePagination
    {
        internal const int PageSize = 100;
        internal const int MaximumPages = 5;
        private const string ApiHost = "api.github.com";

        internal static string FetchLatestStableReleaseJson(string repository, string userAgent)
        {
            return FetchLatestStableReleaseJson(repository, delegate(Uri uri)
            {
                return FetchHttpPage(uri, userAgent);
            });
        }

        internal static string FetchLatestStableReleaseJson(
            string repository, Func<Uri, ReleasePageResponse> fetchPage)
        {
            if (!IsValidRepository(repository)) throw new ArgumentException("Invalid GitHub repository.", "repository");
            if (fetchPage == null) throw new ArgumentNullException("fetchPage");

            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 8 * 1024 * 1024;
            List<KeyValuePair<Version, Dictionary<string, object>>> candidates =
                new List<KeyValuePair<Version, Dictionary<string, object>>>();
            Uri pageUri = CreatePageUri(repository, 1);
            int pageNumber = 0;

            while (pageUri != null)
            {
                pageNumber++;
                ReleasePageResponse page = fetchPage(pageUri);
                if (page == null || page.Json == null) throw new InvalidDataException("GitHub release page was empty.");
                IEnumerable releases = serializer.DeserializeObject(page.Json) as IEnumerable;
                if (releases == null || releases is string) throw new InvalidDataException("GitHub release list was invalid.");
                List<object> releaseEntries = new List<object>();
                foreach (object releaseEntry in releases) releaseEntries.Add(releaseEntry);
                AddStableCandidates(releaseEntries, candidates);

                Uri next = GetNextPageUri(page.LinkHeader, repository, pageNumber);
                if (next == null)
                {
                    if (releaseEntries.Count >= PageSize)
                        throw new InvalidDataException("Release page is full but has no valid next link; refusing an incomplete scan.");
                    break;
                }
                if (pageNumber >= MaximumPages)
                    throw new InvalidDataException("Release scan limit reached; refusing to select a possibly outdated release.");
                pageUri = next;
            }

            if (candidates.Count == 0) return null;
            candidates.Sort(delegate(KeyValuePair<Version, Dictionary<string, object>> left,
                KeyValuePair<Version, Dictionary<string, object>> right)
            {
                int versionOrder = right.Key.CompareTo(left.Key);
                if (versionOrder != 0) return versionOrder;
                return String.CompareOrdinal(Convert.ToString(right.Value["tag_name"]),
                    Convert.ToString(left.Value["tag_name"]));
            });
            return serializer.Serialize(candidates[0].Value);
        }

        internal static Uri GetNextPageUri(string linkHeader, string repository, int currentPage)
        {
            if (String.IsNullOrEmpty(linkHeader)) return null;
            string[] links = SplitLinkHeader(linkHeader);
            Uri nextPage = null;
            foreach (string link in links)
            {
                Match match = Regex.Match(link, "^\\s*<([^>]+)>\\s*(.*)$");
                if (!match.Success) throw new InvalidDataException("GitHub Link header was malformed.");
                Match relMatch = Regex.Match(match.Groups[2].Value,
                    "(?:^|;)\\s*rel\\s*=\\s*(?:\"([^\"]+)\"|([^;\\s]+))", RegexOptions.IgnoreCase);
                if (!relMatch.Success) throw new InvalidDataException("GitHub Link relation was malformed.");
                string relationValue = relMatch.Groups[1].Success ? relMatch.Groups[1].Value : relMatch.Groups[2].Value;
                if (!HasRelation(relationValue, "next")) continue;

                Uri next;
                if (!Uri.TryCreate(match.Groups[1].Value, UriKind.Absolute, out next) ||
                    !String.Equals(next.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase) ||
                    !String.Equals(next.Host, ApiHost, StringComparison.OrdinalIgnoreCase) ||
                    !next.IsDefaultPort || next.UserInfo.Length != 0 || next.Fragment.Length != 0 ||
                    !String.Equals(next.AbsolutePath, "/repos/" + repository + "/releases", StringComparison.Ordinal))
                    throw new InvalidDataException("GitHub pagination link was outside the allowed API endpoint.");

                int perPage;
                int page;
                if (!TryReadPaginationQuery(next.Query, out perPage, out page) || perPage != PageSize || page != currentPage + 1)
                    throw new InvalidDataException("GitHub pagination link had invalid page parameters.");
                if (nextPage != null && !Uri.Compare(nextPage, next, UriComponents.AbsoluteUri, UriFormat.SafeUnescaped, StringComparison.OrdinalIgnoreCase).Equals(0))
                    throw new InvalidDataException("GitHub Link header contained conflicting next pages.");
                nextPage = next;
            }
            return nextPage;
        }

        private static ReleasePageResponse FetchHttpPage(Uri uri, string userAgent)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(uri);
            request.UserAgent = userAgent;
            request.Accept = "application/vnd.github+json";
            request.AllowAutoRedirect = false;
            request.Timeout = 15000;
            request.ReadWriteTimeout = 15000;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (StreamReader reader = new StreamReader(response.GetResponseStream()))
                return new ReleasePageResponse(reader.ReadToEnd(), response.Headers["Link"]);
        }

        private static void AddStableCandidates(IEnumerable releases,
            List<KeyValuePair<Version, Dictionary<string, object>>> candidates)
        {
            foreach (object item in releases)
            {
                Dictionary<string, object> release = item as Dictionary<string, object>;
                if (release == null) continue;
                object draft;
                object prerelease;
                object tag;
                if (!release.TryGetValue("draft", out draft) || !(draft is bool) || (bool)draft) continue;
                if (!release.TryGetValue("prerelease", out prerelease) || !(prerelease is bool) || (bool)prerelease) continue;
                if (!release.TryGetValue("tag_name", out tag)) continue;
                string tagName = Convert.ToString(tag);
                if (!Regex.IsMatch(tagName ?? String.Empty, "^v\\d+\\.\\d+\\.\\d+$", RegexOptions.CultureInvariant)) continue;
                Version version;
                try { version = new Version(tagName.Substring(1)); }
                catch { continue; }
                candidates.Add(new KeyValuePair<Version, Dictionary<string, object>>(version, release));
            }
        }

        private static bool IsValidRepository(string repository)
        {
            if (!Regex.IsMatch(repository ?? String.Empty,
                "^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", RegexOptions.CultureInvariant)) return false;
            string[] parts = repository.Split('/');
            return parts[0] != "." && parts[0] != ".." && parts[1] != "." && parts[1] != "..";
        }

        private static Uri CreatePageUri(string repository, int page)
        {
            return new Uri("https://" + ApiHost + "/repos/" + repository + "/releases?per_page=" + PageSize + "&page=" + page);
        }

        private static bool TryReadPaginationQuery(string query, out int perPage, out int page)
        {
            perPage = 0;
            page = 0;
            string queryText = query ?? String.Empty;
            if (!queryText.StartsWith("?", StringComparison.Ordinal)) return false;
            string[] pairs = queryText.Substring(1).Split('&');
            if (pairs.Length != 2) return false;
            bool hasSize = false;
            bool hasPage = false;
            foreach (string pair in pairs)
            {
                string[] parts = pair.Split('=');
                if (parts.Length != 2) return false;
                if (parts[0] == "per_page" && !hasSize && TryParseCanonicalPageInteger(parts[1], out perPage)) hasSize = true;
                else if (parts[0] == "page" && !hasPage && TryParseCanonicalPageInteger(parts[1], out page)) hasPage = true;
                else return false;
            }
            return hasSize && hasPage;
        }

        private static bool TryParseCanonicalPageInteger(string value, out int result)
        {
            result = 0;
            if (!Regex.IsMatch(value ?? String.Empty, "^(0|[1-9][0-9]*)$", RegexOptions.CultureInvariant)) return false;
            return Int32.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out result);
        }

        private static bool HasRelation(string relations, string expected)
        {
            string[] values = (relations ?? String.Empty).Split(new char[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
            foreach (string value in values)
                if (String.Equals(value, expected, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        private static string[] SplitLinkHeader(string header)
        {
            List<string> values = new List<string>();
            bool inAngle = false;
            bool inQuote = false;
            int start = 0;
            for (int i = 0; i < header.Length; i++)
            {
                char c = header[i];
                if (c == '<' && !inQuote) inAngle = true;
                else if (c == '>' && !inQuote) inAngle = false;
                else if (c == '"' && !inAngle) inQuote = !inQuote;
                else if (c == ',' && !inAngle && !inQuote)
                {
                    values.Add(header.Substring(start, i - start));
                    start = i + 1;
                }
            }
            values.Add(header.Substring(start));
            return values.ToArray();
        }
    }
}
