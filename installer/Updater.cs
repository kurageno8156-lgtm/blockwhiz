using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Security.Principal;
using Microsoft.Win32;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

namespace CraftMateUpdater
{
    internal static class Program
    {
        private static string GetInstallDirectory(string[] args)
        {
            for (int i = 0; i < args.Length - 1; i++)
            {
                if (args[i] == "--worker" || args[i] == "--install-dir")
                    return Path.GetFullPath(args[i + 1]);
            }
            return Path.GetDirectoryName(Application.ExecutablePath);
        }

        private static bool IsAdministrator()
        {
            try
            {
                WindowsIdentity identity = WindowsIdentity.GetCurrent();
                WindowsPrincipal principal = new WindowsPrincipal(identity);
                return principal.IsInRole(WindowsBuiltInRole.Administrator);
            }
            catch { return false; }
        }

        private static string QuoteArgument(string value)
        {
            return "\"" + value.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
        }

        /// <summary>%TEMP%\CraftMate_updater.log に診断ログを追記する。</summary>
        internal static readonly string LogPath =
            Path.Combine(Path.GetTempPath(), "CraftMate_updater.log");

        internal static void Log(string message)
        {
            try
            {
                File.AppendAllText(LogPath,
                    "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss.fff") + "] " + message + Environment.NewLine);
            }
            catch { }
        }

        [STAThread]
        private static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string installDirectory = GetInstallDirectory(args);
            bool isWorker = args.Length > 0 && args[0] == "--worker";
            Log("Main start: args=[" + String.Join(" ", args) + "] installDir=" + installDirectory +
                " isWorker=" + isWorker + " pid=" + Process.GetCurrentProcess().Id +
                " admin=" + IsAdministrator());

            if (!isWorker)
            {
                try
                {
                    string workerDirectory = Path.Combine(Path.GetTempPath(), "CraftMateUpdater-" + Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(workerDirectory);
                    string workerPath = Path.Combine(workerDirectory, "CraftMate_Updater.exe");
                    File.Copy(Application.ExecutablePath, workerPath, true);
                    ProcessStartInfo startInfo = new ProcessStartInfo();
                    startInfo.FileName = workerPath;
                    startInfo.Arguments = "--worker " + QuoteArgument(installDirectory);
                    startInfo.WorkingDirectory = workerDirectory;
                    startInfo.UseShellExecute = true;
                    if (!IsAdministrator()) startInfo.Verb = "runas";
                    Process worker = Process.Start(startInfo);
                    Log("Worker launched: pid=" + (worker != null ? worker.Id.ToString() : "null") +
                        " verb=" + (startInfo.Verb ?? "(none)"));
                }
                catch (Win32Exception error)
                {
                    Log("Worker launch Win32Exception: native=" + error.NativeErrorCode + " " + error.Message);
                    MessageBox.Show(
                        error.NativeErrorCode == 1223 ? "管理者権限が許可されなかったため、更新を開始しませんでした。" : "アップデーターを起動できませんでした: " + error.Message,
                        "BlockWhiz Updater", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                catch (Exception error)
                {
                    Log("Worker launch exception: " + error);
                    MessageBox.Show("アップデーターを起動できませんでした: " + error.Message,
                        "BlockWhiz Updater", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return;
            }

            Log("Worker starting UpdaterForm.");
            Application.Run(new UpdaterForm(installDirectory));
            Log("Worker exiting.");
        }
    }

    internal sealed class UpdaterForm : Form
    {
        private enum UpdateOutcome
        {
            UpToDate,
            Declined,
            Updated
        }

        private const string Repository = "kurageno8156-lgtm/blockwhiz";
        private const long MaximumArchiveBytes = 512L * 1024L * 1024L;
        private readonly string _installDirectory;
        private readonly TextBox _log;
        private readonly ProgressBar _progress;
        private readonly Label _status;
        private readonly Button _closeButton;
        private readonly BackgroundWorker _worker;
        private bool _started;

        public UpdaterForm(string installDirectory)
        {
            _installDirectory = Path.GetFullPath(installDirectory);
            Text = "BlockWhiz Updater";
            Width = 620;
            Height = 430;
            MinimumSize = new System.Drawing.Size(520, 360);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            try { Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Label heading = new Label();
            heading.Text = "BlockWhiz アップデーター";
            heading.Font = new System.Drawing.Font("Segoe UI", 14, System.Drawing.FontStyle.Bold);
            heading.Location = new System.Drawing.Point(18, 14);
            heading.Size = new System.Drawing.Size(560, 30);
            Controls.Add(heading);

            _status = new Label();
            _status.Text = "更新を準備しています...";
            _status.Location = new System.Drawing.Point(20, 55);
            _status.Size = new System.Drawing.Size(565, 24);
            Controls.Add(_status);

            _progress = new ProgressBar();
            _progress.Location = new System.Drawing.Point(20, 83);
            _progress.Size = new System.Drawing.Size(565, 20);
            _progress.Minimum = 0;
            _progress.Maximum = 100;
            _progress.Style = ProgressBarStyle.Continuous;
            Controls.Add(_progress);

            _log = new TextBox();
            _log.Location = new System.Drawing.Point(20, 116);
            _log.Size = new System.Drawing.Size(565, 230);
            _log.Multiline = true;
            _log.ReadOnly = true;
            _log.ScrollBars = ScrollBars.Vertical;
            _log.WordWrap = false;
            _log.Font = new System.Drawing.Font("Consolas", 9);
            Controls.Add(_log);

            _closeButton = new Button();
            _closeButton.Text = "閉じる";
            _closeButton.Location = new System.Drawing.Point(490, 355);
            _closeButton.Size = new System.Drawing.Size(95, 30);
            _closeButton.Enabled = false;
            _closeButton.Click += delegate { Close(); };
            Controls.Add(_closeButton);

            _worker = new BackgroundWorker();
            _worker.WorkerReportsProgress = true;
            _worker.DoWork += UpdateWorker_DoWork;
            _worker.ProgressChanged += UpdateWorker_ProgressChanged;
            _worker.RunWorkerCompleted += UpdateWorker_Completed;
            Shown += UpdaterForm_Shown;
        }

        private void UpdaterForm_Shown(object sender, EventArgs e)
        {
            if (_started) return;
            _started = true;
            _worker.RunWorkerAsync();
        }

        private void UpdateWorker_DoWork(object sender, DoWorkEventArgs e)
        {
            BackgroundWorker worker = (BackgroundWorker)sender;
            Program.Log("DoWork start, installDir=" + _installDirectory);
            try
            {
                e.Result = ApplyLatestUpdate(worker);
                Program.Log("DoWork finished: " + e.Result);
            }
            catch (Exception ex)
            {
                Program.Log("DoWork exception: " + ex);
                throw;
            }
        }

        private void UpdateWorker_ProgressChanged(object sender, ProgressChangedEventArgs e)
        {
            // 進行バーは後退させない（ステップ間の表示ずれ防止）
            if (e.ProgressPercentage >= 0 && e.ProgressPercentage <= 100)
                _progress.Value = Math.Max(_progress.Value, e.ProgressPercentage);
            string message = e.UserState as string;
            if (String.IsNullOrEmpty(message)) return;
            _status.Text = message;
            AppendLog(DateTime.Now.ToString("HH:mm:ss") + "  " + message);
        }

        /// <summary>
        /// ログ追記。node_modules の数万ファイル分の進捗報告で TextBox が肥大化し
        /// UIスレッドが応答不能になるのを防ぐため、古い行を間引く。
        /// </summary>
        private void AppendLog(string line)
        {
            const int MaxLogLength = 120000;
            _log.AppendText(line + Environment.NewLine);
            if (_log.TextLength > MaxLogLength)
            {
                // 先頭半分を削除してテキスト量を抑える（TextBox の AppendText は
                // 全文再描画に近いコストがかかるため、長大化すると UI がフリーズする）
                int cut = _log.TextLength / 2;
                int newline = _log.Text.IndexOf('\n', cut);
                if (newline > 0 && newline < _log.TextLength - 1)
                    _log.Text = _log.Text.Substring(newline + 1);
            }
            _log.SelectionStart = _log.TextLength;
            _log.ScrollToCaret();
        }

        private void UpdateWorker_Completed(object sender, RunWorkerCompletedEventArgs e)
        {
            if (e.Error != null)
            {
                _status.Text = "アップデートに失敗しました。ログを確認してください。";
                AppendLog(DateTime.Now.ToString("HH:mm:ss") + "  エラー: " + e.Error.Message);
                _status.ForeColor = System.Drawing.Color.DarkRed;
            }
            else if (e.Result is UpdateOutcome && (UpdateOutcome)e.Result == UpdateOutcome.Updated)
            {
                _progress.Value = 100;
                _status.Text = "アップデートが完了し、BlockWhizを再起動しました。";
                _status.ForeColor = System.Drawing.Color.DarkGreen;
            }
            else if (e.Result is UpdateOutcome && (UpdateOutcome)e.Result == UpdateOutcome.Declined)
            {
                _status.Text = "アップデートをキャンセルしました。";
            }
            else
            {
                _progress.Value = 100;
                _status.Text = "CraftMate は最新バージョンです。";
                _status.ForeColor = System.Drawing.Color.DarkGreen;
            }
            _closeButton.Enabled = true;
            ScheduleWorkerDirCleanup();
        }

        /// <summary>
        /// ワーカー自身の実行フォルダ (%TEMP%\CraftMateUpdater-*) は実行中は
        /// exe がロックされているため削除できない。フォームを閉じた後に
        /// 別プロセスで遅延削除させ、Temp フォルダの肥大化を防ぐ。
        /// </summary>
        private void ScheduleWorkerDirCleanup()
        {
            try
            {
                string workerDir = Path.GetDirectoryName(Application.ExecutablePath);
                if (String.IsNullOrEmpty(workerDir)) return;
                if (workerDir.IndexOf("CraftMateUpdater-", StringComparison.OrdinalIgnoreCase) < 0) return;
                ProcessStartInfo cleanup = new ProcessStartInfo();
                cleanup.FileName = "cmd.exe";
                cleanup.Arguments = "/d /s /c ping 127.0.0.1 -n 5 >nul & rd /s /q \"" + workerDir + "\"";
                cleanup.UseShellExecute = false;
                cleanup.CreateNoWindow = true;
                cleanup.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(cleanup);
            }
            catch { }
        }

        private void Report(BackgroundWorker worker, int percent, string message)
        {
            Program.Log("progress " + percent + "%: " + message);
            worker.ReportProgress(Math.Max(0, Math.Min(100, percent)), message);
        }

        private UpdateOutcome ApplyLatestUpdate(BackgroundWorker worker)
        {
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
            if (!Directory.Exists(_installDirectory)) throw new DirectoryNotFoundException("インストール先が見つかりません: " + _installDirectory);
            Report(worker, 2, "インストール済みバージョンを確認しています...");
            string packagePath = Path.Combine(_installDirectory, "package.json");
            if (!File.Exists(packagePath)) throw new FileNotFoundException("現在のバージョン情報がありません。", packagePath);
            Dictionary<string, object> installedPackage = DeserializeObject(File.ReadAllText(packagePath));
            string installedVersion = Convert.ToString(installedPackage["version"]);

            Report(worker, 5, "GitHub Releases を確認しています...");
            // releases/latest は bedrock-dashboard 等の別アプリリリースを
            // 返し得るため、一覧から BlockWhiz タグ（vX.Y.Z）のみを選択する。
            string apiUrl = "https://api.github.com/repos/" + Repository + "/releases?per_page=30";
            HttpWebRequest apiRequest = (HttpWebRequest)WebRequest.Create(apiUrl);
            apiRequest.UserAgent = "CraftMate-Updater";
            apiRequest.Accept = "application/vnd.github+json";
            apiRequest.Timeout = 30000;
            apiRequest.ReadWriteTimeout = 30000;
            string releaseJson;
            using (HttpWebResponse response = (HttpWebResponse)apiRequest.GetResponse())
            using (Stream stream = response.GetResponseStream())
            using (StreamReader reader = new StreamReader(stream)) releaseJson = reader.ReadToEnd();

            // 一覧 API は配列で返る。bedrock-dashboard-vX.Y.Z 等の別アプリ
            // タグや draft/prerelease を除外し、BlockWhiz の vX.Y.Z を選択する。
            JavaScriptSerializer listSerializer = new JavaScriptSerializer();
            listSerializer.MaxJsonLength = 8 * 1024 * 1024;
            ArrayList releaseList = listSerializer.DeserializeObject(releaseJson) as ArrayList;
            if (releaseList == null) throw new InvalidDataException("GitHub のリリース一覧を読み取れません。");
            Dictionary<string, object> release = null;
            foreach (object item in releaseList)
            {
                Dictionary<string, object> candidate = item as Dictionary<string, object>;
                if (candidate == null) continue;
                object draftObj, prereleaseObj, tagObj;
                if (candidate.TryGetValue("draft", out draftObj) && draftObj is bool && (bool)draftObj) continue;
                if (candidate.TryGetValue("prerelease", out prereleaseObj) && prereleaseObj is bool && (bool)prereleaseObj) continue;
                if (!candidate.TryGetValue("tag_name", out tagObj)) continue;
                Match m = Regex.Match(Convert.ToString(tagObj) ?? String.Empty, "^v\\d+\\.\\d+\\.\\d+$", RegexOptions.CultureInvariant);
                if (!m.Success) continue;
                release = candidate;
                break;
            }
            if (release == null)
                throw new InvalidOperationException("BlockWhiz のリリースが見つかりません。手動で最新版を確認してください: https://github.com/" + Repository + "/releases");
            string tag = Convert.ToString(release["tag_name"]);
            Match versionMatch = Regex.Match(tag ?? String.Empty, "^v?(\\d+\\.\\d+\\.\\d+)");
            if (!versionMatch.Success) throw new InvalidDataException("GitHub のリリースタグが不正です: " + tag);
            string latestVersion = versionMatch.Groups[1].Value;
            Report(worker, 8, "バージョンを比較しています: 現在 v" + installedVersion + " / 最新 v" + latestVersion);
            if (CompareVersions(latestVersion, installedVersion) <= 0)
            {
                Report(worker, 100, "CraftMate は最新バージョンです (v" + installedVersion + ")。");
                return UpdateOutcome.UpToDate;
            }

            if (!ConfirmUpdate(latestVersion, installedVersion))
            {
                Report(worker, 100, "アップデートをキャンセルしました。");
                return UpdateOutcome.Declined;
            }

            UpdateAsset asset = FindUpdateAsset(release);
            if (asset.IsInstaller)
            {
                // 現行リリースは app_payload.zip を同梱しない。
                // 公式 NSIS インストーラー（BlockWhiz-Setup-*-win-x64.exe）を
                // ダウンロードして起動し、新バージョンのインストールをユーザーに委ねる。
                // ユーザーデータは %LOCALAPPDATA%\CraftMate に保存されているため保持される。
                string installerWorkDir = Path.Combine(Path.GetTempPath(), "CraftMateUpdate-" + Guid.NewGuid().ToString("N"));
                Directory.CreateDirectory(installerWorkDir);
                string installerPath = Path.Combine(installerWorkDir, "BlockWhiz-Setup.exe");
                DownloadInstaller(worker, asset.Url, installerPath, asset.Sha256);
                StopAllRunningCraftMate(worker);
                WaitForPortReleased(worker, 3000);
                Report(worker, 70, "新しいバージョンのインストーラーを起動しています...");
                try
                {
                    Process.Start(new ProcessStartInfo(installerPath) { UseShellExecute = true });
                }
                catch (Exception ex)
                {
                    throw new IOException("インストーラーを起動できませんでした: " + ex.Message +
                        " 保存先: " + installerPath);
                }
                Report(worker, 100, "新しいバージョンのインストーラーを起動しました。" +
                    "インストールが完了したら BlockWhiz を起動してください。");
                return UpdateOutcome.Updated;
            }

            string downloadUrl = asset.Url;
            string workDirectory = Path.Combine(Path.GetTempPath(), "CraftMateUpdate-" + Guid.NewGuid().ToString("N"));
            string archivePath = Path.Combine(workDirectory, "app_payload.zip");
            string stageDirectory = Path.Combine(workDirectory, "stage");
            string backupDirectory = Path.Combine(workDirectory, "backup");
            Directory.CreateDirectory(workDirectory);
            Directory.CreateDirectory(stageDirectory);
            List<FileChange> changes = new List<FileChange>();

            try
            {
                DownloadPayload(worker, downloadUrl, archivePath, asset.Sha256);
                Report(worker, 58, "ZIP 内のパスとバージョンを検証しています...");
                ExtractSafely(archivePath, stageDirectory, worker);
                try { File.Delete(archivePath); } catch { }
                string stagedPackagePath = Path.Combine(stageDirectory, "package.json");
                if (!File.Exists(stagedPackagePath)) throw new InvalidDataException("ZIP に package.json がありません。");
                Dictionary<string, object> stagedPackage = DeserializeObject(File.ReadAllText(stagedPackagePath));
                if (CompareVersions(Convert.ToString(stagedPackage["version"]), latestVersion) != 0)
                    throw new InvalidDataException("ZIP 内のバージョンが GitHub リリースと一致しません。");
                foreach (string required in new string[] { "CraftMate.exe", "CraftMate_Updater.exe", "node.exe", "dist\\index.js", "public\\app.ico" })
                    if (!File.Exists(Path.Combine(stageDirectory, required))) throw new FileNotFoundException("更新ファイルが不足しています: " + required);

                StopAllRunningCraftMate(worker);
                WaitForPortReleased(worker, 3000);
                string[] updateItems = new string[] { "dist", "public", "node_modules", "CraftMate.exe", "CraftMate_Updater.exe", "CraftMate_ScreenViewer.exe", "node.exe", ".env.example", "package.json", "package-lock.json", "README.md", "Uninstall.exe" };
                int total = updateItems.Length;
                for (int i = 0; i < updateItems.Length; i++)
                {
                    string item = updateItems[i];
                    string source = Path.Combine(stageDirectory, item);
                    if (!File.Exists(source) && !Directory.Exists(source)) continue;
                    string destination = Path.Combine(_installDirectory, item);
                    string backup = Path.Combine(backupDirectory, item);
                    bool hadBackup = File.Exists(destination) || Directory.Exists(destination);
                    Directory.CreateDirectory(Path.GetDirectoryName(backup));
                    Directory.CreateDirectory(Path.GetDirectoryName(destination));
                    changes.Add(new FileChange(destination, backup, hadBackup, Directory.Exists(destination)));
                    if (hadBackup)
                    {
                        if (Directory.Exists(destination)) Directory.Move(destination, backup);
                        else File.Move(destination, backup);
                    }
                    if (Directory.Exists(source)) Directory.Move(source, destination);
                    else File.Move(source, destination);
                    Report(worker, 65 + (int)(((i + 1) / (double)total) * 30), "インストール先を更新中... " + item);
                }

                CleanStaleFiles(worker);

                // ファイル置換中に旧プロセスが復活・残存していないか最終確認して再掃除
                StopAllRunningCraftMate(worker);
                WaitForPortReleased(worker, 3000);

                Dictionary<string, object> verifiedPackage = DeserializeObject(File.ReadAllText(packagePath));
                string verifiedVersion = Convert.ToString(verifiedPackage["version"]);
                if (CompareVersions(verifiedVersion, latestVersion) != 0) throw new InvalidDataException("更新後のバージョン確認に失敗しました。");
                Report(worker, 99, "更新を確認しています... (v" + verifiedVersion + ")");
                UpdateArpRegistry(verifiedVersion);
                WaitForPortReleased(worker, 3000);
                StartInstalledLauncherWithVerification(worker);
                Report(worker, 100, "アップデートが完了しました (v" + verifiedVersion + ")。");
                return UpdateOutcome.Updated;
            }
            catch
            {
                RollBack(changes);
                throw;
            }
            finally
            {
                try { Directory.Delete(workDirectory, true); } catch { }
            }
        }

        /// <summary>
        /// アップデート後のクリーンアップ。
        /// 旧バージョンの残存ファイル・一時ファイルを削除するが、
        /// ユーザーデータ（.env、backup/、logs/ など）は保持する。
        /// </summary>
        private void CleanStaleFiles(BackgroundWorker worker)
        {
            // ホワイトリスト: 残してよいインストール先ルートの項目
            HashSet<string> keep = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
                "dist", "public", "node_modules",
                "CraftMate.exe", "CraftMate_Updater.exe", "CraftMate_ScreenViewer.exe",
                "node.exe", ".env", ".env.example", "package.json", "package-lock.json",
                "oauth-clients.json", "craftmate.png",
                "README.md", "Uninstall.exe", "app.ico", "backup", "logs", "log",
                "screen-share", "screenshots"
            };
            string[] tempExtensions = new string[] { ".tmp", ".bak", ".old", ".log" };
            string[] root = Directory.GetFiles(_installDirectory);
            int removed = 0;
            foreach (string file in root)
            {
                string name = Path.GetFileName(file);
                bool isTemp = false;
                foreach (string ext in tempExtensions)
                    if (name.EndsWith(ext, StringComparison.OrdinalIgnoreCase)) { isTemp = true; break; }
                // ルート直下の未知ファイルは旧バージョンの残存物として削除
                // （app_payload.zip、*.log、*.tmp、一時ファイルなど）
                if (!keep.Contains(name) || name.Equals("app_payload.zip", StringComparison.OrdinalIgnoreCase) || isTemp)
                {
                    try { File.Delete(file); removed++; } catch { }
                }
            }
            // 空になった不要フォルダも削除（ユーザーデータ系は keep で保護済み）
            foreach (string dir in Directory.GetDirectories(_installDirectory))
            {
                string name = Path.GetFileName(dir);
                if (keep.Contains(name)) continue;
                try
                {
                    if (Directory.GetFileSystemEntries(dir).Length == 0) { Directory.Delete(dir, false); removed++; }
                }
                catch { }
            }
            if (removed > 0) Report(worker, 97, "不要なファイルを " + removed + " 件削除しました。");

            // %TEMP% 内の過去のアップデート作業フォルダを削除
            try
            {
                string temp = Path.GetTempPath();
                foreach (string dir in Directory.GetDirectories(temp, "CraftMateUpdate-*"))
                {
                    try { Directory.Delete(dir, true); } catch { }
                }
                foreach (string dir in Directory.GetDirectories(temp, "CraftMateUpdater-*"))
                {
                    // 実行中のワーカー自身は削除できないので失敗しても無視
                    try { Directory.Delete(dir, true); } catch { }
                }
            }
            catch { }
        }

        private bool ConfirmUpdate(string latestVersion, string installedVersion)
        {
            bool confirmed = false;
            Invoke(new MethodInvoker(delegate
            {
                DialogResult answer = MessageBox.Show(
                    this,
                    "BlockWhiz の新しいバージョン v" + latestVersion + " があります (現在 v" + installedVersion + ")。\r\n本当にアップデートしますか？",
                    "BlockWhiz Updater",
                    MessageBoxButtons.YesNo,
                    MessageBoxIcon.Question,
                    MessageBoxDefaultButton.Button2);
                confirmed = answer == DialogResult.Yes;
            }));
            return confirmed;
        }

        private static Dictionary<string, object> DeserializeObject(string json)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 8 * 1024 * 1024;
            Dictionary<string, object> value = serializer.DeserializeObject(json) as Dictionary<string, object>;
            if (value == null) throw new InvalidDataException("JSON データを読み取れません。");
            return value;
        }

        private sealed class UpdateAsset
        {
            public string Url;
            public string Name;
            public string Sha256;
            public bool IsInstaller;
        }

        /// <summary>
        /// GitHub API のアセット digest（"sha256:&lt;hex&gt;"）を検証して hex 部分を返す。
        /// digest が無い/形式不正の場合は null（照合不能なアセットは選択しない）。
        /// </summary>
        private static string ParseSha256Digest(string digest)
        {
            if (String.IsNullOrEmpty(digest)) return null;
            const string prefix = "sha256:";
            if (!digest.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)) return null;
            string hex = digest.Substring(prefix.Length);
            if (hex.Length != 64) return null;
            foreach (char c in hex)
                if (!Uri.IsHexDigit(c)) return null;
            return hex.ToLowerInvariant();
        }

        private static string ComputeSha256Hex(string path)
        {
            using (SHA256 sha = SHA256.Create())
            using (FileStream fs = File.OpenRead(path))
            {
                byte[] hash = sha.ComputeHash(fs);
                StringBuilder sb = new StringBuilder(hash.Length * 2);
                foreach (byte b in hash) sb.Append(b.ToString("x2", System.Globalization.CultureInfo.InvariantCulture));
                return sb.ToString();
            }
        }

        /// <summary>
        /// ダウンロード済みファイルの SHA-256 を GitHub API の digest と照合する。
        /// 不一致の場合はファイルを削除して例外（実行・展開には進まない）。
        /// </summary>
        private static void VerifySha256(string path, string expectedHex, string label)
        {
            string actual = ComputeSha256Hex(path);
            if (!String.Equals(actual, expectedHex, StringComparison.OrdinalIgnoreCase))
            {
                try { File.Delete(path); } catch { }
                throw new InvalidDataException(label + " の SHA-256 が GitHub の digest と一致しません。" +
                    "ファイルが破損しているか改ざんされている可能性があるため中止しました。");
            }
        }

        /// <summary>
        /// ダウンロードの最終 URL（リダイレクト先）を検証する。
        /// github.com のリリース配信および *.githubusercontent.com のみ許可する。
        /// </summary>
        private static void ValidateDownloadResponse(HttpWebResponse response, string label)
        {
            Uri uri = response.ResponseUri;
            if (uri == null || uri.Scheme != Uri.UriSchemeHttps)
                throw new InvalidDataException(label + " のダウンロード先が不正です。");
            string host = uri.Host;
            if (!String.Equals(host, "github.com", StringComparison.OrdinalIgnoreCase) &&
                !String.Equals(host, "release-assets.githubusercontent.com", StringComparison.OrdinalIgnoreCase) &&
                !host.EndsWith(".githubusercontent.com", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException(label + " のダウンロード先が信頼できるホストではありません: " + host);
        }

        /// <summary>
        /// リリースアセットから更新パッケージを選択する。
        /// 優先順位:
        /// 1. app_payload.zip … 旧 CraftMate レイアウト向けのファイル置換用 ZIP
        ///    （旧リリースにのみ存在。ファイル単位で安全に上書きできる）
        /// 2. BlockWhiz-Setup-*-win-x64.exe … 現行リリースの公式 NSIS インストーラー
        ///    （ダウンロードして起動し、ユーザーに新バージョンをインストールさせる）
        /// どちらも無い場合は InvalidDataException（手動更新への案内を含む）。
        /// GitHub API の digest（SHA-256）が無いアセットは照合できないため選択しない。
        /// </summary>
        private static UpdateAsset FindUpdateAsset(Dictionary<string, object> release)
        {
            object[] assets = release.ContainsKey("assets") ? release["assets"] as object[] : null;
            if (assets == null) throw new InvalidDataException("GitHub リリースにアセットがありません。");
            UpdateAsset payload = null;
            UpdateAsset installer = null;
            foreach (object assetObject in assets)
            {
                Dictionary<string, object> asset = assetObject as Dictionary<string, object>;
                if (asset == null || !asset.ContainsKey("name")) continue;
                string name = Convert.ToString(asset["name"]);
                string url = asset.ContainsKey("browser_download_url") ? Convert.ToString(asset["browser_download_url"]) : null;
                if (String.IsNullOrEmpty(url)) continue;
                string sha256 = ParseSha256Digest(asset.ContainsKey("digest") ? Convert.ToString(asset["digest"]) : null);
                if (sha256 == null) continue; // digest が無いアセットは照合できないため選択しない
                Uri parsed;
                if (!Uri.TryCreate(url, UriKind.Absolute, out parsed) || parsed.Scheme != Uri.UriSchemeHttps ||
                    !String.Equals(parsed.Host, "github.com", StringComparison.OrdinalIgnoreCase) ||
                    !parsed.AbsolutePath.Contains("/releases/download/"))
                    continue; // 信頼できない URL のアセットは候補から除外
                if (String.Equals(name, "app_payload.zip", StringComparison.OrdinalIgnoreCase))
                {
                    payload = new UpdateAsset { Url = url, Name = name, Sha256 = sha256, IsInstaller = false };
                }
                else if (name.StartsWith("BlockWhiz-Setup-", StringComparison.OrdinalIgnoreCase) &&
                         name.EndsWith("-win-x64.exe", StringComparison.OrdinalIgnoreCase) && installer == null)
                {
                    installer = new UpdateAsset { Url = url, Name = name, Sha256 = sha256, IsInstaller = true };
                }
            }
            if (payload != null) return payload;
            if (installer != null) return installer;
            throw new InvalidDataException(
                "このリリースには自動更新用のパッケージがありません。" +
                "https://github.com/kurageno8156-lgtm/blockwhiz/releases/latest から手動で更新してください。");
        }

        private void DownloadPayload(BackgroundWorker worker, string url, string destination, string expectedSha256)
        {
            Report(worker, 10, "GitHub から app_payload.zip をダウンロードしています...");
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.UserAgent = "CraftMate-Updater";
            request.Timeout = 600000;
            request.ReadWriteTimeout = 120000;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            {
            ValidateDownloadResponse(response, "更新 ZIP");
            using (Stream input = response.GetResponseStream())
            using (FileStream output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                long total = response.ContentLength;
                if (total > MaximumArchiveBytes) throw new InvalidDataException("更新 ZIP が上限サイズを超えています。");
                byte[] buffer = new byte[65536];
                long received = 0;
                int read;
                int lastPercent = -1;
                while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                {
                    received += read;
                    if (received > MaximumArchiveBytes) throw new InvalidDataException("更新 ZIP が上限サイズを超えています。");
                    output.Write(buffer, 0, read);
                    int percent = total > 0 ? (int)(received * 100 / total) : 0;
                    if (percent >= lastPercent + 5)
                    {
                        lastPercent = percent;
                        Report(worker, 10 + (int)(percent * 0.42), "ダウンロード中... " + percent + "%");
                    }
                }
            }
            }
            VerifySha256(destination, expectedSha256, "更新 ZIP");
            byte[] signature = new byte[4];
            using (FileStream file = File.OpenRead(destination))
            {
                if (file.Read(signature, 0, signature.Length) != signature.Length ||
                    !(signature[0] == 0x50 && signature[1] == 0x4B))
                    throw new InvalidDataException("ダウンロードしたファイルは有効な ZIP ではありません。");
            }
            Report(worker, 54, "ダウンロードが完了しました。ZIP を解凍しています...");
        }

        /// <summary>
        /// 公式インストーラー（PE 実行ファイル）をダウンロードする。
        /// MZ シグネチャで検証し、壊れた/HTMLエラーページのダウンロードを弾く。
        /// </summary>
        private void DownloadInstaller(BackgroundWorker worker, string url, string destination, string expectedSha256)
        {
            Report(worker, 10, "GitHub から新しいバージョンのインストーラーをダウンロードしています...");
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.UserAgent = "CraftMate-Updater";
            request.Timeout = 600000;
            request.ReadWriteTimeout = 120000;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            {
            ValidateDownloadResponse(response, "更新インストーラー");
            using (Stream input = response.GetResponseStream())
            using (FileStream output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                long total = response.ContentLength;
                if (total > MaximumArchiveBytes) throw new InvalidDataException("更新インストーラーが上限サイズを超えています。");
                byte[] buffer = new byte[65536];
                long received = 0;
                int read;
                int lastPercent = -1;
                while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                {
                    received += read;
                    if (received > MaximumArchiveBytes) throw new InvalidDataException("更新インストーラーが上限サイズを超えています。");
                    output.Write(buffer, 0, read);
                    int percent = total > 0 ? (int)(received * 100 / total) : 0;
                    if (percent >= lastPercent + 5)
                    {
                        lastPercent = percent;
                        Report(worker, 10 + (int)(percent * 0.42), "ダウンロード中... " + percent + "%");
                    }
                }
            }
            }
            VerifySha256(destination, expectedSha256, "更新インストーラー");
            byte[] signature = new byte[2];
            using (FileStream file = File.OpenRead(destination))
            {
                if (file.Read(signature, 0, signature.Length) != signature.Length ||
                    !(signature[0] == 0x4D && signature[1] == 0x5A))
                    throw new InvalidDataException("ダウンロードしたファイルは有効な実行ファイルではありません。");
            }
            Report(worker, 54, "インストーラーのダウンロードが完了しました。");
        }

        private void ExtractSafely(string archivePath, string stageDirectory, BackgroundWorker worker)
        {
            string root = Path.GetFullPath(stageDirectory).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            using (ZipArchive archive = ZipFile.OpenRead(archivePath))
            {
                int count = 0;
                int total = archive.Entries.Count;
                // node_modules は数万ファイルになるため、報告は最大100回程度に抑える
                // （報告のたびにUIへメッセージが飛び、ログ追記コストが累積してフリーズするのを防ぐ）
                int reportEvery = Math.Max(20, total / 100);
                foreach (ZipArchiveEntry entry in archive.Entries)
                {
                    string destination = Path.GetFullPath(Path.Combine(stageDirectory, entry.FullName));
                    if (!destination.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("ZIP に展開先外を指すパスがあります。");
                    int unixType = (entry.ExternalAttributes >> 16) & 0xF000;
                    if (unixType == 0xA000) throw new InvalidDataException("ZIP にシンボリックリンクは許可されていません。");
                    if (String.IsNullOrEmpty(entry.Name)) Directory.CreateDirectory(destination);
                    else
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(destination));
                        entry.ExtractToFile(destination, true);
                    }
                    count++;
                    if (count % reportEvery == 0 || count == total)
                        Report(worker, 58 + (int)(count / (double)total * 4),
                            "ZIP を解凍中... " + count + "/" + total);
                }
            }
            Report(worker, 62, "ZIP の解凍が完了しました。ファイルを置き換えています...");
        }

        /// <summary>
        /// アップデート前の強化版クリーンアップ。
        /// 1) インストール先ディレクトリ配下の実行ファイルを持つ全プロセスを Kill
        ///    （node.exe / CraftMate.exe / CraftMate_Updater.exe / CraftMate_ScreenViewer.exe 等）
        /// 2) ポート3000のリスナーをパス不問で Kill（開発フォルダ等の古い node.exe 対策）
        /// 3) ポート解放を最大15秒待機
        /// </summary>
        private void StopAllRunningCraftMate(BackgroundWorker worker)
        {
            Report(worker, 64, "実行中の BlockWhiz 関連プロセスをすべて停止しています...");
            string installRoot = Path.GetFullPath(_installDirectory).TrimEnd('\\') + "\\";
            int selfPid = Process.GetCurrentProcess().Id;
            int killed = 0;
            foreach (Process process in Process.GetProcesses())
            {
                try
                {
                    if (process.Id == selfPid) continue;
                    string executable;
                    try { executable = process.MainModule.FileName; }
                    catch { continue; } // アクセス不可・他ビットネス等はスキップ
                    if (!executable.StartsWith(installRoot, StringComparison.OrdinalIgnoreCase)) continue;
                    string name = process.ProcessName;
                    try
                    {
                        process.Kill();
                        if (!process.WaitForExit(10000))
                        {
                            try { process.Kill(); } catch { }
                            process.WaitForExit(3000);
                        }
                        killed++;
                        Report(worker, 64, "プロセスを停止しました: " + name + " (PID " + process.Id + ")");
                    }
                    catch { /* 権限不足等はポートキル側で拾う */ }
                }
                catch { }
                finally { try { process.Dispose(); } catch { } }
            }

            // ポート3000を掴んでいるプロセスを実行パス不問で終了する
            KillProcessOnPort(3000);

            // CraftMate のアプリモードブラウザ（Chrome/Edge, --user-data-dir=...\CraftMate\BrowserProfile）
            // を強制終了する。更新後に古いダッシュボードが残る問題を防ぐ。
            KillCraftMateBrowserProcesses(worker);

            // ポート解放待ち（最大15秒）
            for (int i = 0; i < 30; i++)
            {
                if (!IsPortListening(3000)) break;
                Thread.Sleep(500);
            }
            Report(worker, 64, "クリーンアップ完了（" + killed + " プロセスを停止）。");
        }

        /// <summary>
        /// LISTENING 中の PID を取得して Kill する。
        /// netstat -ano は IPv6 ワイルドカード ([::]:port) の LISTEN を環境によって
        /// 出力しないため、Get-NetTCPConnection で補完してから Kill する。
        /// </summary>
        private void KillProcessOnPort(int port)
        {
            var pids = new HashSet<int>();
            try
            {
                var psi = new ProcessStartInfo("powershell.exe",
                    "-NoProfile -NonInteractive -Command \"Get-NetTCPConnection -LocalPort " + port +
                    " -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess\"")
                {
                    RedirectStandardOutput = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                };
                using (Process ps = Process.Start(psi))
                {
                    if (ps != null)
                    {
                        string psOut = ps.StandardOutput.ReadToEnd();
                        ps.WaitForExit(15000);
                        foreach (string token in psOut.Split(new char[] { ' ', '\r', '\n', '\t' }, StringSplitOptions.RemoveEmptyEntries))
                        {
                            int pid;
                            if (int.TryParse(token, out pid) && pid > 0) pids.Add(pid);
                        }
                    }
                }
            }
            catch { }
            try
            {
                var psi = new ProcessStartInfo("netstat", "-ano")
                {
                    RedirectStandardOutput = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                };
                using (Process netstat = Process.Start(psi))
                {
                    if (netstat == null) return;
                    string output = netstat.StandardOutput.ReadToEnd();
                    netstat.WaitForExit(10000);
                    foreach (string line in output.Split('\n'))
                    {
                        // TCP    0.0.0.0:3000  ...  LISTENING    1234
                        var m = System.Text.RegularExpressions.Regex.Match(
                            line, @"TCP\s+\S+:" + port + @"\s+\S+\s+LISTENING\s+(\d+)");
                        int pid;
                        if (m.Success && int.TryParse(m.Groups[1].Value, out pid)) pids.Add(pid);
                    }
                }
            }
            catch { }
            int selfPid = Process.GetCurrentProcess().Id;
            foreach (int pid in pids)
            {
                if (pid == selfPid) continue;
                try
                {
                    using (Process proc = Process.GetProcessById(pid))
                    {
                        proc.Kill();
                        proc.WaitForExit(5000);
                    }
                }
                catch { }
            }
        }

        /// <summary>
        /// CraftMate 専用プロファイル（BrowserProfile）を使う Chrome/Edge の
        /// アプリモードプロセスをコマンドラインから特定して強制終了する。
        /// 通常のブラウジング用 Chrome/Edge（別プロファイル）は対象外。
        /// </summary>
        private void KillCraftMateBrowserProcesses(BackgroundWorker worker)
        {
            try
            {
                // Win32_Process の CommandLine に "CraftMate\BrowserProfile" を含む
                // chrome.exe / msedge.exe のみを停止する（--app= の有無は問わない）。
                // -Command の入れ子引用符は powershell.exe の引数解析で壊れることが
                // あるため、UTF-16LE Base64 の -EncodedCommand で渡す。
                string psScript =
                    "$procs = Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' or Name='msedge.exe'\" | " +
                    "Where-Object { " +
                    "($_.CommandLine -match 'BrowserProfile' -and ($_.CommandLine -match 'CraftMate' -or $_.CommandLine -match '127\\.0\\.0\\.1:3000')) -or " +
                    "($_.CommandLine -match '--app=' -and $_.CommandLine -match '127\\.0\\.0\\.1:3000' -and $_.CommandLine -match 'user-data-dir') " +
                    "}; " +
                    "$killed = 0; " +
                    "foreach ($p in $procs) { try { Stop-Process -Id $p.ProcessId -Force -ErrorAction Stop; $killed++; Write-Output ('killed pid=' + $p.ProcessId + ' name=' + $p.Name) } catch {} }; " +
                    "Write-Output ('killed=' + $killed)";
                byte[] utf16 = System.Text.Encoding.Unicode.GetBytes(psScript);
                string encoded = Convert.ToBase64String(utf16);
                var psi = new ProcessStartInfo("powershell.exe",
                    "-NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + encoded)
                {
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                };
                using (Process ps = Process.Start(psi))
                {
                    if (ps == null) { Report(worker, 64, "ブラウザ終了処理: powershell を起動できませんでした。"); return; }
                    // stderr を先に非同期読みしてデッドロックを防ぐ
                    var stderrTask = ps.StandardError.ReadToEndAsync();
                    string stdout = ps.StandardOutput.ReadToEnd();
                    string stderr = stderrTask.Result;
                    if (!ps.WaitForExit(30000))
                    {
                        try { ps.Kill(); } catch { }
                        Report(worker, 64, "ブラウザ終了処理がタイムアウトしました。");
                        return;
                    }
                    string summary = (stdout ?? "").Trim();
                    if (ps.ExitCode != 0 || !String.IsNullOrEmpty(stderr))
                        Report(worker, 64, "ブラウザ終了処理の警告: " + (stderr ?? "").Trim() + " " + summary);
                    else
                        Report(worker, 64, "古いダッシュボード（アプリモードブラウザ）を終了しました。" + (String.IsNullOrEmpty(summary) ? "" : " (" + summary + ")"));
                }
            }
            catch (Exception ex)
            {
                Report(worker, 64, "ブラウザの終了処理をスキップしました: " + ex.Message);
            }
        }

        private static bool IsPortListening(int port)
        {
            try
            {
                using (var client = new System.Net.Sockets.TcpClient())
                {
                    var result = client.BeginConnect("127.0.0.1", port, null, null);
                    bool connected = result.AsyncWaitHandle.WaitOne(800);
                    if (connected && client.Connected)
                    {
                        try { client.EndConnect(result); } catch { }
                        return true;
                    }
                }
            }
            catch { }
            return false;
        }

        private void WaitForPortReleased(BackgroundWorker worker, int port)
        {
            for (int i = 0; i < 30; i++)
            {
                if (!IsPortListening(port)) return;
                Thread.Sleep(500);
            }
            Report(worker, 65, "警告: ポート " + port + " がまだ使用中です。起動時に競合する可能性があります。");
        }

        private void StopInstalledNode(BackgroundWorker worker)
        {
            string expectedNode = Path.GetFullPath(Path.Combine(_installDirectory, "node.exe"));
            Report(worker, 64, "実行中の BlockWhiz サーバーを停止しています...");
            foreach (Process process in Process.GetProcessesByName("node"))
            {
                try
                {
                    string executable = process.MainModule.FileName;
                    if (!String.Equals(Path.GetFullPath(executable), expectedNode, StringComparison.OrdinalIgnoreCase)) continue;
                    process.Kill();
                    if (!process.WaitForExit(15000)) throw new IOException("BlockWhiz サーバーを停止できませんでした。");
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception error)
                {
                    throw new IOException("実行中の BlockWhiz サーバーを停止できません: " + error.Message);
                }
                finally { process.Dispose(); }
            }
            Thread.Sleep(500);
        }

        private void StopInstalledLauncher(BackgroundWorker worker)
        {
            string expectedLauncher = Path.GetFullPath(Path.Combine(_installDirectory, "CraftMate.exe"));
            Report(worker, 64, "起動中の BlockWhiz を終了しています...");
            foreach (Process process in Process.GetProcessesByName("CraftMate"))
            {
                try
                {
                    string executable = process.MainModule.FileName;
                    if (!String.Equals(Path.GetFullPath(executable), expectedLauncher, StringComparison.OrdinalIgnoreCase)) continue;
                    process.Kill();
                    if (!process.WaitForExit(15000)) throw new IOException("起動中の BlockWhiz を終了できませんでした。");
                }
                catch (InvalidOperationException) { }
                catch (System.ComponentModel.Win32Exception error)
                {
                    throw new IOException("起動中の BlockWhiz を終了できません: " + error.Message);
                }
                finally { process.Dispose(); }
            }
            Thread.Sleep(500);
        }

        private void StartInstalledLauncher()
        {
            string launcherPath = Path.Combine(_installDirectory, "CraftMate.exe");
            if (!File.Exists(launcherPath)) throw new FileNotFoundException("更新後の CraftMate.exe が見つかりません。", launcherPath);
            ProcessStartInfo startInfo = new ProcessStartInfo();
            startInfo.FileName = launcherPath;
            startInfo.WorkingDirectory = _installDirectory;
            startInfo.UseShellExecute = true;
            Process.Start(startInfo);
        }

        /// <summary>
        /// 新バージョンの Launcher を起動し、ダッシュボード (/api/version) が
        /// 実際にHTTP応答するまで検証する。応答が無い場合はポートを解放して
        /// 1回だけ再起動を試みる（ERR_CONNECTION_REFUSED 対策）。
        /// </summary>
        private void StartInstalledLauncherWithVerification(BackgroundWorker worker)
        {
            // 更新中に復活・残存した古いダッシュボードブラウザを、新しい
            // ランチャーがブラウザを開く直前にもう一度掃除する。
            try { KillCraftMateBrowserProcesses(worker); } catch { }
            StartInstalledLauncher();
            Report(worker, 99, "新しいバージョンの起動を確認しています...");
            if (WaitForDashboardHttp(90)) return;

            // サーバーが立ち上がらなかった: 残存プロセスを掃除して1回だけ再試行
            Report(worker, 99, "サーバーの応答がありません。プロセスを掃除して再起動します...");
            try { StopAllRunningCraftMate(worker); } catch { }
            WaitForPortReleased(worker, 3000);
            try
            {
                StartInstalledLauncher();
            }
            catch (Exception ex)
            {
                Report(worker, 99, "再起動に失敗しました: " + ex.Message);
                return;
            }
            if (!WaitForDashboardHttp(90))
            {
                Report(worker, 99, "警告: ダッシュボードがまだ応答しません。手動で CraftMate.exe を起動してください。");
            }
        }

        /// <summary>
        /// アップデート成功後に Windows「アプリと機能」の表示を更新する。
        /// InstallLocation がこのインストール先と一致する Uninstall キーを探し、
        /// DisplayVersion / InstallDate / Publisher / DisplayName を最新化する。
        /// 失敗しても更新自体は成功扱い（レジストリは補助情報のため）。
        /// </summary>
        private void UpdateArpRegistry(string verifiedVersion)
        {
            try
            {
                string uninstallRoot = @"Software\Microsoft\Windows\CurrentVersion\Uninstall";
                string[] knownKeys = new string[] { "CraftMate" };
                using (RegistryKey root = Registry.CurrentUser.OpenSubKey(uninstallRoot, false))
                {
                    if (root == null) return;
                    foreach (string sub in root.GetSubKeyNames())
                    {
                        using (RegistryKey probe = root.OpenSubKey(sub, false))
                        {
                            if (probe == null) continue;
                            string loc = probe.GetValue("InstallLocation") as string;
                            if (string.IsNullOrEmpty(loc)) continue;
                            try
                            {
                                if (string.Equals(Path.GetFullPath(loc.TrimEnd('\\')), _installDirectory.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                                {
                                    knownKeys = new string[] { sub };
                                    break;
                                }
                            }
                            catch { }
                        }
                    }
                }
                foreach (string keyName in knownKeys)
                {
                    using (RegistryKey key = Registry.CurrentUser.OpenSubKey(uninstallRoot + "\\" + keyName, true))
                    {
                        if (key == null) continue;
                        key.SetValue("DisplayVersion", verifiedVersion, RegistryValueKind.String);
                        key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"), RegistryValueKind.String);
                        key.SetValue("Publisher", "BlockWhiz Team", RegistryValueKind.String);
                        key.SetValue("DisplayName", "BlockWhiz - Minecraft AI Agent", RegistryValueKind.String);
                    }
                }
            }
            catch { /* レジストリ更新失敗は無視 */ }
        }

        /// <summary>http://127.0.0.1:3000/api/version が応答するまで待機（最大秒）。</summary>
        private bool WaitForDashboardHttp(int maxSeconds)
        {
            var deadline = DateTime.UtcNow.AddSeconds(maxSeconds);
            while (DateTime.UtcNow < deadline)
            {
                try
                {
                    var request = (System.Net.HttpWebRequest)System.Net.WebRequest.Create("http://127.0.0.1:3000/api/version");
                    request.Timeout = 3000;
                    request.Method = "GET";
                    using (var response = (System.Net.HttpWebResponse)request.GetResponse())
                    {
                        if ((int)response.StatusCode >= 200 && (int)response.StatusCode < 500) return true;
                    }
                }
                catch { /* 未起動・接続拒否などはリトライ */ }
                Thread.Sleep(1000);
            }
            return false;
        }

        private static void RollBack(List<FileChange> changes)
        {
            for (int i = changes.Count - 1; i >= 0; i--)
            {
                FileChange change = changes[i];
                try
                {
                    if (Directory.Exists(change.Destination)) Directory.Delete(change.Destination, true);
                    else if (File.Exists(change.Destination)) File.Delete(change.Destination);
                    if (change.HadBackup)
                    {
                        Directory.CreateDirectory(Path.GetDirectoryName(change.Destination));
                        if (change.WasDirectory) Directory.Move(change.Backup, change.Destination);
                        else File.Move(change.Backup, change.Destination);
                    }
                }
                catch { }
            }
        }

        private static int CompareVersions(string left, string right)
        {
            Match a = Regex.Match(left ?? String.Empty, "^(\\d+)\\.(\\d+)\\.(\\d+)");
            Match b = Regex.Match(right ?? String.Empty, "^(\\d+)\\.(\\d+)\\.(\\d+)");
            if (!a.Success || !b.Success) throw new InvalidDataException("バージョン番号を解釈できません。");
            for (int i = 1; i <= 3; i++)
            {
                int av = Int32.Parse(a.Groups[i].Value);
                int bv = Int32.Parse(b.Groups[i].Value);
                if (av != bv) return av.CompareTo(bv);
            }
            return 0;
        }

        private sealed class FileChange
        {
            public string Destination;
            public string Backup;
            public bool HadBackup;
            public bool WasDirectory;
            public FileChange(string destination, string backup, bool hadBackup, bool wasDirectory)
            {
                Destination = destination;
                Backup = backup;
                HadBackup = hadBackup;
                WasDirectory = wasDirectory;
            }
        }
    }
}
