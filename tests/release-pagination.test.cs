using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Web.Script.Serialization;
using CraftMateRelease;

internal static class ReleasePaginationTests
{
    private const string Repository = "kurageno8156-lgtm/blockwhiz";
    private static int _assertions;

    private static void Assert(bool condition, string message)
    {
        _assertions++;
        if (!condition) throw new Exception("FAIL: " + message);
    }

    private static void ThrowsInvalidData(Action action, string message)
    {
        bool thrown = false;
        try { action(); }
        catch (InvalidDataException) { thrown = true; }
        Assert(thrown, message);
    }

    private static string Release(string tag, bool draft, bool prerelease)
    {
        return "{\"tag_name\":\"" + tag + "\",\"draft\":" + draft.ToString().ToLowerInvariant() +
            ",\"prerelease\":" + prerelease.ToString().ToLowerInvariant() + "}";
    }

    private static string Page(params string[] entries)
    {
        return "[" + String.Join(",", entries) + "]";
    }

    public static int Main()
    {
        try { return Run(); }
        catch (Exception ex)
        {
            Console.WriteLine("FAIL " + ex.GetType().Name + ": " + ex.Message);
            return 1;
        }
    }

    private static int Run()
    {
        int calls = 0;
        string selected = ReleasePagination.FetchLatestStableReleaseJson(Repository, delegate(Uri uri)
        {
            calls++;
            if (calls == 1)
            {
                Assert(uri.AbsoluteUri == "https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=1", "first page is fixed to the expected API/repository and page size");
                string links = "<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\", " +
                    "<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=4>; rel=\"last\"";
                return new ReleasePageResponse(Page(Release("bedrock-dashboard-v99.0.0", false, false), Release("v1.9.5", false, false)), links);
            }
            Assert(uri.Query == "?per_page=100&page=2", "follows the validated next page");
            return new ReleasePageResponse(Page(
                Release("v1.10.0", false, false), Release("v99.0.0", true, false),
                Release("v98.0.0", false, true), Release("v1.99.0-rc.1", false, false)), null);
        });
        Assert(calls == 2, "stops when there is no next link");
        Assert(selected.Contains("v1.10.0"), "selects highest numeric stable version across pages");
        Assert(!selected.Contains("bedrock-dashboard"), "ignores other product tags");

        string tiedVersion = ReleasePagination.FetchLatestStableReleaseJson(Repository, delegate(Uri uri)
        {
            return new ReleasePageResponse(Page(Release("v01.9.1", false, false), Release("v1.9.1", false, false)), null);
        });
        Assert(tiedVersion.Contains("\"tag_name\":\"v1.9.1\""), "uses the same ordinal tag tie-breaker when numeric versions are equal");

        int apiErrorCalls = 0;
        bool apiErrorPropagated = false;
        try
        {
            ReleasePagination.FetchLatestStableReleaseJson(Repository, delegate(Uri uri)
            {
                apiErrorCalls++;
                if (apiErrorCalls == 1)
                    return new ReleasePageResponse(Page(Release("v1.9.0", false, false)),
                        "<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"");
                throw new WebException("mock API unavailable");
            });
        }
        catch (WebException) { apiErrorPropagated = true; }
        Assert(apiErrorPropagated && apiErrorCalls == 2, "propagates API errors instead of returning the older page's release");

        bool timeoutPropagated = false;
        int timeoutCalls = 0;
        try
        {
            ReleasePagination.FetchLatestStableReleaseJson(Repository, delegate(Uri uri)
            {
                timeoutCalls++;
                if (timeoutCalls == 1)
                    return new ReleasePageResponse(Page(Release("v1.8.9", false, false)),
                        "<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"");
                throw new WebException("mock request timeout", WebExceptionStatus.Timeout);
            });
        }
        catch (WebException error) { timeoutPropagated = error.Status == WebExceptionStatus.Timeout; }
        Assert(timeoutPropagated && timeoutCalls == 2, "propagates HttpWebRequest timeouts instead of returning the older page's release");

        string commaTitle = "<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"; title=\"page, two\"";
        Assert(ReleasePagination.GetNextPageUri(commaTitle, Repository, 1).Query == "?per_page=100&page=2", "does not split commas inside quoted Link parameters");
        string multipleRelations = "<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"prev next\"";
        Assert(ReleasePagination.GetNextPageUri(multipleRelations, Repository, 1) != null, "recognizes next among multiple relation tokens");
        Assert(ReleasePagination.GetNextPageUri("<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"prev\"", Repository, 1) == null, "ignores non-next links");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("not-a-link; rel=\"next\"", Repository, 1);
        }, "rejects malformed Link header entries instead of stopping early");

        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("<https://evil.example/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"", Repository, 1);
        }, "rejects a Link to any host other than api.github.com");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("<https://api.github.com/repos/attacker/other/releases?per_page=100&page=2>; rel=\"next\"", Repository, 1);
        }, "rejects a Link to any repository other than the configured repository");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("<http://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"", Repository, 1);
        }, "rejects non-HTTPS Links");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("<https://user@api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"", Repository, 1);
        }, "rejects Links containing user information");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("<https://api.github.com/repos/" + Repository + "/releases?per_page=30&page=2>; rel=\"next\"", Repository, 1);
        }, "rejects unexpected page sizes");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("</repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"", Repository, 1);
        }, "rejects relative pagination Links");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=4>; rel=\"next\"", Repository, 1);
        }, "rejects skipped page numbers");
        ThrowsInvalidData(delegate
        {
            ReleasePagination.GetNextPageUri("<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=2>; rel=\"next\"", Repository, 2);
        }, "rejects duplicate/current page links");

        string queryCasesPath = System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "release-pagination-query-cases.json");
        JavaScriptSerializer queryCaseSerializer = new JavaScriptSerializer();
        IEnumerable queryCases = queryCaseSerializer.DeserializeObject(File.ReadAllText(queryCasesPath)) as IEnumerable;
        Assert(queryCases != null && !(queryCases is string), "loads the shared TypeScript/C# pagination query cases");
        foreach (object queryCaseItem in queryCases)
        {
            Dictionary<string, object> queryCase = queryCaseItem as Dictionary<string, object>;
            string query = Convert.ToString(queryCase["query"]);
            string caseName = Convert.ToString(queryCase["name"]);
            bool expectedAccepted = Convert.ToBoolean(queryCase["accepted"]);
            bool accepted = false;
            try
            {
                string link = "<https://api.github.com/repos/" + Repository + "/releases" + query + ">; rel=\"next\"";
                accepted = ReleasePagination.GetNextPageUri(link, Repository, 1) != null;
            }
            catch (InvalidDataException) { accepted = false; }
            Assert(accepted == expectedAccepted, "C# query acceptance matches the shared case: " + caseName);
        }

        int boundedCalls = 0;
        ThrowsInvalidData(delegate
        {
            ReleasePagination.FetchLatestStableReleaseJson(Repository, delegate(Uri uri)
            {
                boundedCalls++;
                int current = Int32.Parse(uri.Query.Substring(uri.Query.LastIndexOf("page=", StringComparison.Ordinal) + 5));
                string link = "<https://api.github.com/repos/" + Repository + "/releases?per_page=100&page=" + (current + 1) + ">; rel=\"next\"";
                return new ReleasePageResponse(Page(Release("v1.0." + current, false, false)), link);
            });
        }, "fails closed if an unscanned page might contain a newer release");
        Assert(boundedCalls == ReleasePagination.MaximumPages, "never requests more than the configured maximum number of pages");

        bool badRepoRejected = false;
        try { ReleasePagination.FetchLatestStableReleaseJson("evil.example/other/path", delegate(Uri uri) { throw new Exception("must not call"); }); }
        catch (ArgumentException) { badRepoRejected = true; }
        Assert(badRepoRejected, "validates repository input before making requests");

        string setupSource = File.ReadAllText(System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Setup.cs"));
        string updaterSource = File.ReadAllText(System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Updater.cs"));
        Assert(setupSource.Contains("ReleasePagination.FetchLatestStableReleaseJson") &&
            updaterSource.Contains("ReleasePagination.FetchLatestStableReleaseJson"), "Setup and Updater both use the shared release selector");
        Assert(setupSource.Contains("\"kurageno8156-lgtm/blockwhiz\"") &&
            updaterSource.Contains("Repository = \"kurageno8156-lgtm/blockwhiz\""), "Setup and Updater target the same repository");
        Assert(!updaterSource.Contains("releases/latest") && !setupSource.Contains("releases/latest"),
            "Setup and Updater never reference releases/latest (it resolves to the newest release of any app)");
        string resolveStart = "private string ResolveLatestAssetUrl(";
        int resolveIndex = setupSource.IndexOf(resolveStart, StringComparison.Ordinal);
        int resolveEnd = setupSource.IndexOf("const string nameMarker", resolveIndex, StringComparison.Ordinal);
        Assert(resolveIndex >= 0 && resolveEnd > resolveIndex &&
            !setupSource.Substring(resolveIndex, resolveEnd - resolveIndex).Contains("catch"),
            "Setup does not swallow release lookup errors and continue toward installer launch");
        Assert(setupSource.Contains("if (installerUrl != null)") &&
            setupSource.IndexOf("HandoffToOfficialInstaller(installerUrl", StringComparison.Ordinal) > setupSource.IndexOf("if (installerUrl != null)", StringComparison.Ordinal),
            "Setup only launches the fallback installer after a verified asset URL is resolved");

        ThrowsInvalidData(delegate
        {
            ReleasePagination.FetchLatestStableReleaseJson(Repository, delegate(Uri uri)
            {
                List<string> fullPage = new List<string>();
                for (int i = 0; i < ReleasePagination.PageSize; i++) fullPage.Add(Release("v1.0." + i, false, false));
                return new ReleasePageResponse(Page(fullPage.ToArray()), null);
            });
        }, "fails closed if a full page is returned without a verifiable next link");

        Console.WriteLine("PASS " + _assertions + " assertions; no network used");
        return 0;
    }
}
