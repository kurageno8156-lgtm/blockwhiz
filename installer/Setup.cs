using System;
using System.Collections;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Runtime.InteropServices;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CraftMateSetup
{
    internal static class InstallerIcon
    {
        public static void Apply(Form form)
        {
            using (Stream iconStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("CraftMate.app.ico"))
            {
                if (iconStream == null) return;
                using (Icon appIcon = new Icon(iconStream))
                {
                    form.Icon = (Icon)appIcon.Clone();
                }
            }
        }

        public static Bitmap CreateBitmap()
        {
            using (Stream iconStream = Assembly.GetExecutingAssembly().GetManifestResourceStream("CraftMate.app.ico"))
            {
                if (iconStream == null) return null;
                using (MemoryStream iconBuffer = new MemoryStream())
                {
                    iconStream.CopyTo(iconBuffer);
                    byte[] iconData = iconBuffer.ToArray();
                    if (iconData.Length < 6 || BitConverter.ToUInt16(iconData, 0) != 0 || BitConverter.ToUInt16(iconData, 2) != 1)
                    {
                        return null;
                    }

                    int imageCount = BitConverter.ToUInt16(iconData, 4);
                    int selectedOffset = -1;
                    int selectedSize = 0;
                    int largestDimension = 0;
                    for (int i = 0; i < imageCount; i++)
                    {
                        int entryOffset = 6 + (i * 16);
                        if (entryOffset + 16 > iconData.Length) break;
                        int width = iconData[entryOffset] == 0 ? 256 : iconData[entryOffset];
                        int height = iconData[entryOffset + 1] == 0 ? 256 : iconData[entryOffset + 1];
                        int dimension = Math.Max(width, height);
                        int imageSize = (int)BitConverter.ToUInt32(iconData, entryOffset + 8);
                        int imageOffset = (int)BitConverter.ToUInt32(iconData, entryOffset + 12);
                        if (imageSize <= 0 || imageOffset < 0 || imageOffset + imageSize > iconData.Length) continue;
                        if (dimension > largestDimension)
                        {
                            largestDimension = dimension;
                            selectedOffset = imageOffset;
                            selectedSize = imageSize;
                        }
                    }

                    if (selectedOffset < 0) return null;
                    byte[] pngSignature = new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 };
                    bool isPng = selectedSize >= pngSignature.Length;
                    for (int i = 0; isPng && i < pngSignature.Length; i++)
                    {
                        if (iconData[selectedOffset + i] != pngSignature[i]) isPng = false;
                    }
                    if (!isPng) return null;

                    using (MemoryStream pngStream = new MemoryStream(iconData, selectedOffset, selectedSize))
                    using (Image source = Image.FromStream(pngStream))
                    {
                        Bitmap resized = new Bitmap(64, 64, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
                        using (System.Drawing.Graphics graphics = System.Drawing.Graphics.FromImage(resized))
                        {
                            graphics.Clear(Color.Transparent);
                            graphics.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
                            graphics.PixelOffsetMode = System.Drawing.Drawing2D.PixelOffsetMode.HighQuality;
                            graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.HighQuality;
                            graphics.DrawImage(source, new Rectangle(0, 0, 64, 64));
                        }
                        return resized;
                    }
                }
            }
        }
    }

    // =================================================================
    // 言語選択ダイアログ
    // =================================================================
    public class LanguageForm : Form
    {
        private ComboBox _languageList;

        public string SelectedLanguage { get; private set; }

        public LanguageForm()
        {
            SelectedLanguage = "en";

            Text = "\u0042\u006c\u006f\u0063\u006b\u0057\u0068\u0069\u007a \u0053\u0065\u0074\u0075\u0070 - \u8a00\u8a9e\u9078\u629e";
            Size = new Size(420, 280);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            ShowInTaskbar = true;
            InstallerIcon.Apply(this);

            var lblInstruction = new Label();
            lblInstruction.Text = "\u8a00\u8a9e\u3092\u9078\u629e\u3057\u3066\u304f\u3060\u3055\u3044\u3002";
            lblInstruction.Font = new Font("Segoe UI", 10, FontStyle.Bold);
            lblInstruction.Location = new Point(24, 24);
            lblInstruction.AutoSize = true;
            lblInstruction.Width = 360;

            _languageList = new ComboBox();
            _languageList.DropDownStyle = ComboBoxStyle.DropDownList;
            _languageList.Location = new Point(24, 64);
            _languageList.Width = 360;
            _languageList.Items.Add(new LanguageItem("\u65e5\u672c\u8a9e", "ja"));
            _languageList.Items.Add(new LanguageItem("\u0045\u006e\u0067\u006c\u0069\u0073\u0068", "en"));
            _languageList.Items.Add(new LanguageItem("\ud55c\uad6d\uc5b4", "ko"));
            _languageList.Items.Add(new LanguageItem("\u0045\u0073\u0070\u0061\u00f1\u006f\u006c", "es"));
            _languageList.Items.Add(new LanguageItem("\u0042\u0061\u0068\u0061\u0073\u0061 \u0049\u006e\u0064\u006f\u006e\u0065\u0073\u0069\u0061", "id"));
            _languageList.Items.Add(new LanguageItem("\u4e2d\u6587 (\u7b80\u4f53)", "zh"));
            _languageList.Items.Add(new LanguageItem("\u0939\u093f\u0928\u094d\u0926\u0940", "hi"));
            _languageList.SelectedIndex = 0;

            var btnOk = new Button();
            btnOk.Text = "\u004f\u004b";
            btnOk.Location = new Point(300, 156);
            btnOk.Width = 84;
            btnOk.DialogResult = DialogResult.OK;
            btnOk.Click += delegate
            {
                SelectedLanguage = ((LanguageItem)_languageList.SelectedItem).Code;
                Close();
            };

            AcceptButton = btnOk;

            Controls.Add(lblInstruction);
            Controls.Add(_languageList);
            Controls.Add(btnOk);
        }

        private sealed class LanguageItem
        {
            public string Display { get; private set; }
            public string Code { get; private set; }

            public LanguageItem(string display, string code)
            {
                Display = display;
                Code = code;
            }

            public override string ToString()
            {
                return Display;
            }
        }
    }


    // =================================================================
    // UIテキスト多言語辞書
    // =================================================================
    internal static class UITexts
    {
        private static readonly Dictionary<string, Dictionary<string, string>> _texts =
            new Dictionary<string, Dictionary<string, string>>
            {
                {
                    "ja", new Dictionary<string, string>
                    {
                        { "Header", "\u0042\u006c\u006f\u0063\u006b\u0057\u0068\u0069\u007a\u0020セットアップ" },
                        { "SelectFolder", "インストール先の親フォルダー\u003a" },
                        { "Browse", "参照\u2026" },
                        { "Install", "インストール" },
                        { "LogHeader", "\u003e\u003e\u003e\u0020ログ出力" },
                        { "Downloading", "\u003e\u003e\u003e\u0020ダウンロード中\u2026" },
                        { "Extracting", "\u003e\u003e\u003e\u0020抽出中\u2026" },
                        { "Completed", "インストールが完了しました。" },
                        { "CreatingShortcuts", "\u003e\u003e\u003e\u0020ショートカットを作成中\u2026" },
                        { "ShortcutsCreated", "\u003e\u003e\u003e\u0020ショートカットの作成が完了しました。" }
                    }
                },
                {
                    "en", new Dictionary<string, string>
                    {
                        { "Header", "\u0042\u006c\u006f\u0063\u006b\u0057\u0068\u0069\u007a\u0020\u0053\u0065\u0074\u0075\u0070" },
                        { "SelectFolder", "\u0049\u006e\u0073\u0074\u0061\u006c\u006c\u0020\u0042\u0061\u0073\u0065\u0020\u0046\u006f\u006c\u0064\u0065\u0072\u003a" },
                        { "Browse", "\u0042\u0072\u006f\u0077\u0073\u0065\u002e\u002e\u002e" },
                        { "Install", "\u0049\u006e\u0073\u0074\u0061\u006c\u006c" },
                        { "LogHeader", "\u003e\u003e\u003e\u0020\u004c\u006f\u0067\u0020\u006f\u0075\u0074\u0070\u0075\u0074" },
                        { "Downloading", "\u003e\u003e\u003e\u0020\u0044\u006f\u0077\u006e\u006c\u006f\u0061\u0064\u0069\u006e\u0067\u002e\u002e\u002e" },
                        { "Extracting", "\u003e\u003e\u003e\u0020\u0045\u0078\u0074\u0072\u0061\u0063\u0074\u0069\u006e\u0067\u002e\u002e\u002e" },
                        { "Completed", "\u0049\u006e\u0073\u0074\u0061\u006c\u006c\u0061\u0074\u0069\u006f\u006e\u0020\u0063\u006f\u006d\u0070\u006c\u0065\u0074\u0065\u002e" },
                        { "CreatingShortcuts", "\u003e\u003e\u003e\u0020\u0043\u0072\u0065\u0061\u0074\u0069\u006e\u0067\u0020\u0073\u0068\u006f\u0072\u0074\u0063\u0075\u0074\u0073\u002e\u002e\u002e" },
                        { "ShortcutsCreated", "\u003e\u003e\u003e\u0020\u0053\u0068\u006f\u0072\u0074\u0063\u0075\u0074\u0073\u0020\u0063\u0072\u0065\u0061\u0074\u0065\u0064\u002e" }
                    }
                },
                {
                    "ko", new Dictionary<string, string>
                    {
                        { "Header", "\ube14\ub85d\uc704\uc988\u0020\uc124\uce58" },
                        { "SelectFolder", "\uc124\uce58\ud560\u0020\uae30\ubcf8\u0020\ud3f4\ub354\u003a" },
                        { "Browse", "\ucc3e\uc544\ubcf4\uae30\u002e\u002e\u002e" },
                        { "Install", "\uc124\uce58" },
                        { "LogHeader", "\u003e\u003e\u003e\u0020\ub85c\uadf8\u0020\ucd9c\ub825" },
                        { "Downloading", "\u003e\u003e\u003e\u0020\ub2e4\uc6b4\ub85c\ub4dc\u0020\uc911\u002e\u002e\u002e" },
                        { "Extracting", "\u003e\u003e\u003e\u0020\uc555\ucd95\u0020\ud574\uc81c\u0020\uc911\u002e\u002e\u002e" },
                        { "Completed", "\uc124\uce58\uac00\u0020\uc644\ub8cc\ub418\uc5c8\uc2b5\ub2c8\ub2e4\u002e" },
                        { "CreatingShortcuts", "\u003e\u003e\u003e\u0020\ubc14\ub85c\uac00\uae30\u0020\ub9cc\ub4e4\uae30\u0020\uc911\u002e\u002e\u002e" },
                        { "ShortcutsCreated", "\u003e\u003e\u003e\u0020\ubc14\ub85c\uac00\uae30\u0020\uc0dd\uc131\uc774\u0020\uc644\ub8cc\ub418\uc5c8\uc2b5\ub2c8\ub2e4\u002e" }
                    }
                },
                {
                    "es", new Dictionary<string, string>
                    {
                        { "Header", "\u0043\u006f\u006e\u0066\u0069\u0067\u0075\u0072\u0061\u0063\u0069\u00f3\u006e\u0020\u0064\u0065\u0020\u0042\u006c\u006f\u0063\u006b\u0057\u0068\u0069\u007a" },
                        { "SelectFolder", "\u0043\u0061\u0072\u0070\u0065\u0074\u0061\u0020\u0064\u0065\u0020\u0069\u006e\u0073\u0074\u0061\u006c\u0061\u0063\u0069\u00f3\u006e\u0020\u0062\u0061\u0073\u0065\u003a" },
                        { "Browse", "\u0045\u0078\u0061\u006d\u0069\u006e\u0061\u0072\u002e\u002e\u002e" },
                        { "Install", "\u0049\u006e\u0073\u0074\u0061\u006c\u0061\u0072" },
                        { "LogHeader", "\u003e\u003e\u003e\u0020\u0053\u0061\u006c\u0069\u0064\u0061\u0020\u0064\u0065\u006c\u0020\u0072\u0065\u0067\u0069\u0073\u0074\u0072\u006f" },
                        { "Downloading", "\u003e\u003e\u003e\u0020\u0044\u0065\u0073\u0063\u0061\u0072\u0067\u0061\u006e\u0064\u006f\u002e\u002e\u002e" },
                        { "Extracting", "\u003e\u003e\u003e\u0020\u0045\u0078\u0074\u0072\u0061\u0079\u0065\u006e\u0064\u006f\u002e\u002e\u002e" },
                        { "Completed", "\u0049\u006e\u0073\u0074\u0061\u006c\u0061\u0063\u0069\u00f3\u006e\u0020\u0063\u006f\u006d\u0070\u006c\u0065\u0074\u0061\u002e" },
                        { "CreatingShortcuts", "\u003e\u003e\u003e\u0020\u0043\u0072\u0065\u0061\u006e\u0064\u006f\u0020\u0061\u0063\u0063\u0065\u0073\u006f\u0073\u0020\u0064\u0069\u0072\u0065\u0063\u0074\u006f\u0073\u002e\u002e\u002e" },
                        { "ShortcutsCreated", "\u003e\u003e\u003e\u0020\u0041\u0063\u0063\u0065\u0073\u006f\u0073\u0020\u0064\u0069\u0072\u0065\u0063\u0074\u006f\u0073\u0020\u0063\u0072\u0065\u0061\u0064\u006f\u0073\u002e" }
                    }
                },
                {
                    "id", new Dictionary<string, string>
                    {
                        { "Header", "\u0050\u0065\u006e\u0067\u0061\u0074\u0075\u0072\u0061\u006e\u0020\u0042\u006c\u006f\u0063\u006b\u0057\u0068\u0069\u007a" },
                        { "SelectFolder", "\u0046\u006f\u006c\u0064\u0065\u0072\u0020\u0069\u006e\u0073\u0074\u0061\u006c\u0061\u0073\u0069\u0020\u0064\u0061\u0073\u0061\u0072\u003a" },
                        { "Browse", "\u0054\u0065\u006c\u0075\u0073\u0075\u0072\u0069\u002e\u002e\u002e" },
                        { "Install", "\u0049\u006e\u0073\u0074\u0061\u006c" },
                        { "LogHeader", "\u003e\u003e\u003e\u0020\u004b\u0065\u006c\u0075\u0061\u0072\u0061\u006e\u0020\u006c\u006f\u0067" },
                        { "Downloading", "\u003e\u003e\u003e\u0020\u004d\u0065\u006e\u0067\u0075\u006e\u0064\u0075\u0068\u002e\u002e\u002e" },
                        { "Extracting", "\u003e\u003e\u003e\u0020\u004d\u0065\u006e\u0067\u0065\u006b\u0073\u0074\u0072\u0061\u006b\u002e\u002e\u002e" },
                        { "Completed", "\u0049\u006e\u0073\u0074\u0061\u006c\u0061\u0073\u0069\u0020\u0073\u0065\u006c\u0065\u0073\u0061\u0069\u002e" },
                        { "CreatingShortcuts", "\u003e\u003e\u003e\u0020\u004d\u0065\u006d\u0062\u0075\u0061\u0074\u0020\u0070\u0069\u006e\u0074\u0061\u0073\u0061\u006e\u002e\u002e\u002e" },
                        { "ShortcutsCreated", "\u003e\u003e\u003e\u0020\u0050\u0069\u006e\u0074\u0061\u0073\u0061\u006e\u0020\u0074\u0065\u006c\u0061\u0068\u0020\u0064\u0069\u0062\u0075\u0061\u0074\u002e" }
                    }
                },
                {
                    "zh", new Dictionary<string, string>
                    {
                        { "Header", "\u0042\u006c\u006f\u0063\u006b\u0057\u0068\u0069\u007a\u0020\u8bbe\u7f6e" },
                        { "SelectFolder", "\u5b89\u88c5\u57fa\u6587\u4ef6\u5939\u003a" },
                        { "Browse", "\u6d4f\u89c8\u002e\u002e\u002e" },
                        { "Install", "\u5b89\u88c5" },
                        { "LogHeader", "\u003e\u003e\u003e\u0020\u65e5\u5fd7\u8f93\u51fa" },
                        { "Downloading", "\u003e\u003e\u003e\u0020\u6b63\u5728\u4e0b\u8f7d\u002e\u002e\u002e" },
                        { "Extracting", "\u003e\u003e\u003e\u0020\u6b63\u5728\u89e3\u538b\u002e\u002e\u002e" },
                        { "Completed", "\u5b89\u88c5\u5b8c\u6210\u3002" },
                        { "CreatingShortcuts", "\u003e\u003e\u003e\u0020\u6b63\u5728\u521b\u5efa\u5feb\u6377\u65b9\u5f0f\u002e\u002e\u002e" },
                        { "ShortcutsCreated", "\u003e\u003e\u003e\u0020\u5feb\u6377\u65b9\u5f0f\u5df2\u521b\u5efa\u3002" }
                    }
                },
                {
                    "hi", new Dictionary<string, string>
                    {
                        { "Header", "\u092c\u094d\u0932\u0949\u0915\u0935\u094d\u0939\u093f\u091c\u093c\u0020\u0938\u0947\u091f\u0905\u092a" },
                        { "SelectFolder", "\u0907\u0902\u0938\u094d\u091f\u0949\u0932\u0020\u092c\u0947\u0938\u0020\u092b\u094b\u0932\u094d\u0921\u0930\u003a" },
                        { "Browse", "\u092c\u094d\u0930\u093e\u0909\u091c\u093c\u0020\u0915\u0930\u0947\u0902\u002e\u002e\u002e" },
                        { "Install", "\u0907\u0902\u0938\u094d\u091f\u0949\u0932\u0020\u0915\u0930\u0947\u0902" },
                        { "LogHeader", "\u003e\u003e\u003e\u0020\u0932\u0949\u0917\u0020\u0906\u0909\u091f\u092a\u0941\u091f" },
                        { "Downloading", "\u003e\u003e\u003e\u0020\u0921\u093e\u0909\u0928\u0932\u094b\u0921\u0020\u0939\u094b\u0020\u0930\u0939\u093e\u0020\u0939\u0948\u002e\u002e\u002e" },
                        { "Extracting", "\u003e\u003e\u003e\u0020\u0928\u093f\u0915\u093e\u0932\u0020\u0930\u0939\u093e\u0020\u0939\u0948\u002e\u002e\u002e" },
                        { "Completed", "\u0907\u0902\u0938\u094d\u091f\u0949\u0932\u0947\u0936\u0928\u0020\u092a\u0942\u0930\u093e\u0020\u0939\u094b\u0020\u0917\u092f\u093e\u0964" },
                        { "CreatingShortcuts", "\u003e\u003e\u003e\u0020\u0936\u0949\u0930\u094d\u091f\u0915\u091f\u0020\u092c\u0928\u093e\u090f\u0020\u091c\u093e\u0020\u0930\u0939\u0947\u0020\u0939\u0948\u0902\u002e\u002e\u002e" },
                        { "ShortcutsCreated", "\u003e\u003e\u003e\u0020\u0936\u0949\u0930\u094d\u091f\u0915\u091f\u0020\u092c\u0928\u0020\u0917\u090f\u0020\u0939\u0948\u0902\u0964" }
                    }
                }
            };

        public static string Get(string lang, string key)
        {
            if (string.IsNullOrEmpty(lang)) lang = "en";
            Dictionary<string, string> dict = _texts["en"];
            _texts.TryGetValue(lang, out dict);
            string text = key;
            dict.TryGetValue(key, out text);
            return text;
        }
    }

    // =================================================================
    // 利用規約・プライバシーポリシー
    // =================================================================
    public class TermsForm : Form
    {
        public TermsForm(string lang)
        {
            Text = lang == "ja" ? "利用規約とプライバシーポリシー" : "Terms and Privacy Policy";
            Size = new Size(560, 480);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            BackColor = Color.FromArgb(245, 245, 245);
            ShowInTaskbar = true;
            InstallerIcon.Apply(this);

            Label heading = new Label();
            heading.Text = lang == "ja" ? "利用規約・プライバシーポリシー" : "Terms of Use and Privacy Policy";
            heading.Font = new Font("Segoe UI", 14, FontStyle.Bold);
            heading.Location = new Point(20, 16);
            heading.AutoSize = true;

            TextBox policy = new TextBox();
            policy.Location = new Point(20, 55);
            policy.Size = new Size(500, 285);
            policy.Multiline = true;
            policy.ReadOnly = true;
            policy.ScrollBars = ScrollBars.Vertical;
            policy.WordWrap = true;
            policy.BackColor = Color.White;
            policy.Text = lang == "ja"
                ? "【利用規約】\r\nBlockWhizはMinecraftの操作を支援するソフトウェアです。本ソフトウェアは現状有姿で提供され、利用者は自身の責任で使用するものとします。ゲーム、アカウント、サーバーの利用規約を守り、他の利用者に迷惑をかけないでください。作者は、本ソフトウェアの利用または利用不能によって生じた損害について、法令で認められる範囲で責任を負いません。\r\n\r\n【プライバシーポリシー】\r\n本インストーラーは、インストールのために必要なファイルをGitHubからダウンロードします。アプリは、利用者が設定したAIサービスの接続先にプロンプトやゲーム状態を送信する場合があります。送信される情報の取扱いは、利用するサービスのポリシーに従います。開発者が独自に個人情報を収集・販売することを目的とした機能はありません。APIキーなどの秘密情報を共有しないでください。"
                : "TERMS OF USE\r\nBlockWhiz is software that assists with Minecraft gameplay. It is provided as is, and you use it at your own risk. Follow the terms of the game, your account, and each server, and do not disrupt other players. To the extent permitted by law, the authors are not liable for damage arising from use or inability to use this software.\r\n\r\nPRIVACY POLICY\r\nThis installer downloads required files from GitHub. The application may send prompts and game state to the AI service you configure. Handling of that information is governed by the service provider's policies. The developers do not intend to collect or sell personal information through a dedicated feature. Do not share API keys or other secrets. ";

            CheckBox agree = new CheckBox();
            agree.Text = lang == "ja" ? "利用規約とプライバシーポリシーに同意する" : "I agree to the Terms and Privacy Policy";
            agree.Location = new Point(20, 352);
            agree.AutoSize = true;

            Button next = new Button();
            next.Text = lang == "ja" ? "次へ" : "Next";
            next.Location = new Point(420, 395);
            next.Size = new Size(100, 32);
            next.Enabled = false;
            next.DialogResult = DialogResult.OK;
            agree.CheckedChanged += delegate { next.Enabled = agree.Checked; };
            next.Click += delegate {
                DialogResult = System.Windows.Forms.DialogResult.OK;
                Close();
            };

            Controls.Add(heading);
            Controls.Add(policy);
            Controls.Add(agree);
            Controls.Add(next);
            AcceptButton = next;
        }
    }

    // =================================================================
    // メインインストーラー画面
    // =================================================================
    public class InstallerForm : Form
    {
        private string _lang;
        private string _latestReleaseJson;
        private Label _lblTitle, _lblPath, _lblStatus, _lblUpdate, _lblRecommendation;
        private TextBox _txtPath, _txtLog;
        private Button _btnBrowse, _btnInstall;
        private CheckBox _chkLaunch;
        private ProgressBar _progressBar;
        private PictureBox _picAppIcon;

        private const string CurrentVersion = "1.6.3";
        // releases/latest は bedrock-dashboard 等の別アプリリリースを
        // 返し得るため、一覧から BlockWhiz タグ（vX.Y.Z）のみを選択する。
        private const string GitHubApiUrl = "https://api.github.com/repos/kurageno8156-lgtm/blockwhiz/releases?per_page=30";
        // ダウンロード URL は固定しない。リリース構成が変わっても
        // 最新リリースのアセットから実行時に解決する（app_payload.zip 廃止済み）。

        public InstallerForm(string lang)
        {
            _lang = lang;

            Text = UITexts.Get(_lang, "Header");
            Size = new Size(600, 550);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(245, 245, 245);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false; MinimizeBox = false;
            ShowInTaskbar = true;
            InstallerIcon.Apply(this);

            _picAppIcon = new PictureBox();
            _picAppIcon.Image = InstallerIcon.CreateBitmap();
            if (_picAppIcon.Image != null)
            {
                _picAppIcon.Location = new Point(20, 18);
                _picAppIcon.Size = new Size(64, 64);
                _picAppIcon.SizeMode = PictureBoxSizeMode.Zoom;
                Controls.Add(_picAppIcon);
            }

            // タイトル（エメラルドグリーン）
            _lblTitle = new Label();
            _lblTitle.Text = UITexts.Get(_lang, "Header");
            _lblTitle.Font = new Font("Segoe UI", 18, FontStyle.Bold);
            _lblTitle.ForeColor = Color.FromArgb(16, 185, 129); // 緑
            _lblTitle.Location = new Point(100, 30);
            _lblTitle.AutoSize = true;

            // アップデート通知ラベル
            _lblUpdate = new Label();
            _lblUpdate.Text = "";
            _lblUpdate.ForeColor = Color.Red;
            _lblUpdate.Location = new Point(100, 65);
            _lblUpdate.AutoSize = true;
            _lblUpdate.Visible = false;

            // インストール先
            _lblPath = new Label();
            _lblPath.Text = UITexts.Get(_lang, "SelectFolder");
            _lblPath.Location = new Point(20, 90);
            _lblPath.AutoSize = true;

            _txtPath = new TextBox();
            _txtPath.Location = new Point(20, 115);
            _txtPath.Width = 450;
            _txtPath.Text = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs",
                "CraftMate");

            _btnBrowse = new Button();
            _btnBrowse.Text = UITexts.Get(_lang, "Browse");
            _btnBrowse.Location = new Point(480, 113);
            _btnBrowse.Width = 80;
            _btnBrowse.Click += delegate {
                using (FolderBrowserDialog dlg = new FolderBrowserDialog()) {
                    if (dlg.ShowDialog() == DialogResult.OK) _txtPath.Text = dlg.SelectedPath;
                }
            };

            _lblRecommendation = new Label();
            _lblRecommendation.Text = _lang == "ja"
                ? "推奨: 書き込み可能なユーザーフォルダにインストールしてください"
                : "Recommended: Install in a user-writable folder.";
            _lblRecommendation.Location = new Point(20, 145);
            _lblRecommendation.AutoSize = true;
            _lblRecommendation.ForeColor = Color.DarkSlateGray;

            // 起動チェックボックス
            _chkLaunch = new CheckBox();
            _chkLaunch.Text = _lang == "ja" ? "インストール後にBlockWhizを起動する" : "Launch BlockWhiz after installation";
            _chkLaunch.Location = new Point(20, 170);
            _chkLaunch.AutoSize = true;
            _chkLaunch.Checked = true;

            // インストールボタン（緑）
            _btnInstall = new Button();
            _btnInstall.Text = UITexts.Get(_lang, "Install");
            _btnInstall.Location = new Point(400, 210);
            _btnInstall.Width = 160;
            _btnInstall.Height = 35;
            _btnInstall.BackColor = Color.FromArgb(16, 185, 129);
            _btnInstall.ForeColor = Color.White;
            _btnInstall.FlatStyle = FlatStyle.Flat;
            _btnInstall.FlatAppearance.BorderSize = 0;
            _btnInstall.Click += delegate { StartInstall(); };

            // ステータス
            _lblStatus = new Label();
            _lblStatus.Text = _lang == "ja" ? "準備完了" : "Ready";
            _lblStatus.Location = new Point(20, 220);
            _lblStatus.AutoSize = true;
            _lblStatus.ForeColor = Color.Gray;

            // プログレスバー
            _progressBar = new ProgressBar();
            _progressBar.Location = new Point(20, 250);
            _progressBar.Width = 540;
            _progressBar.Height = 20;

            // ログ
            _txtLog = new TextBox();
            _txtLog.Location = new Point(20, 280);
            _txtLog.Width = 540;
            _txtLog.Height = 200;
            _txtLog.Multiline = true;
            _txtLog.ScrollBars = ScrollBars.Vertical;
            _txtLog.ReadOnly = true;
            _txtLog.BackColor = Color.White;
            _txtLog.ForeColor = Color.DimGray;
            _txtLog.Text = UITexts.Get(_lang, "LogHeader") + Environment.NewLine;

            Controls.Add(_lblTitle);
            Controls.Add(_lblUpdate);
            Controls.Add(_lblPath); Controls.Add(_txtPath); Controls.Add(_btnBrowse);
            Controls.Add(_lblRecommendation);
            Controls.Add(_chkLaunch);
            Controls.Add(_btnInstall);
            Controls.Add(_lblStatus);
            Controls.Add(_progressBar);
            Controls.Add(_txtLog);

            // アップデートチェックを非同期で開始
            ThreadPool.QueueUserWorkItem(delegate { CheckForUpdates(); });
        }

        // セマンティックバージョンの数値比較（1.3.10 > 1.3.9 を正しく判定）
        private static int CompareVersions(string a, string b)
        {
            string[] pa = (a ?? "").Split('.');
            string[] pb = (b ?? "").Split('.');
            for (int i = 0; i < 3; i++)
            {
                int na = 0, nb = 0;
                if (i < pa.Length) int.TryParse(pa[i], out na);
                if (i < pb.Length) int.TryParse(pb[i], out nb);
                if (na != nb) return na.CompareTo(nb);
            }
            return 0;
        }

        /// <summary>
        /// GitHub のリリース一覧から BlockWhiz の最新リリース（vX.Y.Z タグ）
        /// を1件選び、そのリリースオブジェクトの JSON を返す。
        /// bedrock-dashboard-vX.Y.Z など別アプリのタグや draft/prerelease は除外する。
        /// </summary>
        private static string FetchLatestBlockWhizReleaseJson()
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(GitHubApiUrl);
            req.UserAgent = "CraftMateSetup";
            req.Timeout = 30000;
            req.ReadWriteTimeout = 30000;
            string json;
            using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
            using (StreamReader reader = new StreamReader(res.GetResponseStream()))
            {
                json = reader.ReadToEnd();
            }
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 8 * 1024 * 1024;
            ArrayList list = serializer.DeserializeObject(json) as ArrayList;
            if (list == null) return null;
            foreach (object item in list)
            {
                Dictionary<string, object> candidate = item as Dictionary<string, object>;
                if (candidate == null) continue;
                object draftObj, prereleaseObj, tagObj;
                if (candidate.TryGetValue("draft", out draftObj) && draftObj is bool && (bool)draftObj) continue;
                if (candidate.TryGetValue("prerelease", out prereleaseObj) && prereleaseObj is bool && (bool)prereleaseObj) continue;
                if (!candidate.TryGetValue("tag_name", out tagObj)) continue;
                if (!System.Text.RegularExpressions.Regex.IsMatch(
                        Convert.ToString(tagObj) ?? String.Empty,
                        "^v\\d+\\.\\d+\\.\\d+$",
                        System.Text.RegularExpressions.RegexOptions.CultureInvariant)) continue;
                return serializer.Serialize(candidate);
            }
            return null;
        }

        // アップデート確認
        private void CheckForUpdates()
        {
            try
            {
                string json = FetchLatestBlockWhizReleaseJson();
                if (json != null)
                {
                    _latestReleaseJson = json;
                    // 簡易パース（tag_name を探す）
                    int idx = json.IndexOf("\"tag_name\":\"");
                    if (idx >= 0)
                    {
                        int start = idx + 12;
                        int end = json.IndexOf("\"", start);
                        // "v1.3.108" などから数値バージョン部分だけを抽出
                        string raw = json.Substring(start, end - start);
                        var sb = new System.Text.StringBuilder();
                        foreach (char c in raw)
                        {
                            if (char.IsDigit(c) || c == '.') sb.Append(c);
                            else if (sb.Length > 0) break;
                        }
                        string latestVersion = sb.ToString().TrimEnd('.');
                        if (latestVersion != "" && CompareVersions(latestVersion, CurrentVersion) > 0)
                        {
                            Invoke(new Action(delegate {
                                _lblUpdate.Text = _lang == "ja" ? "新しいアップデートがあります: v" + latestVersion : "Update available: v" + latestVersion;
                                _lblUpdate.Visible = true;
                            }));
                        }
                    }
                }
            }
            catch { }
        }

        private void StartInstall()
        {
            _btnInstall.Enabled = false;
            _lblStatus.Text = _lang == "ja" ? "インストール中..." : "Installing...";
            ThreadPool.QueueUserWorkItem(delegate { DoInstall(); });
        }

        /// <summary>
        /// GitHub API のアセット digest（"sha256:&lt;hex&gt;"）を検証して hex 部分を返す。
        /// </summary>
        private static string ParseSha256Digest(string digest)
        {
            if (string.IsNullOrEmpty(digest)) return null;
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
        /// 不一致の場合はファイルを削除して例外を投げる。
        /// </summary>
        private static void VerifySha256(string path, string expectedHex)
        {
            string actual = ComputeSha256Hex(path);
            if (!string.Equals(actual, expectedHex, StringComparison.OrdinalIgnoreCase))
            {
                try { File.Delete(path); } catch { }
                throw new InvalidDataException("ダウンロードしたファイルの SHA-256 が GitHub の digest と一致しません。破損または改ざんの可能性があるため中止しました。");
            }
        }

        /// <summary>
        /// ダウンロードの最終 URL（リダイレクト先）を検証する。
        /// github.com のリリース配信および *.githubusercontent.com のみ許可する。
        /// </summary>
        private static void ValidateDownloadResponse(System.Net.HttpWebResponse response)
        {
            Uri uri = response.ResponseUri;
            if (uri == null || uri.Scheme != Uri.UriSchemeHttps)
                throw new InvalidDataException("ダウンロード先が不正です。");
            string host = uri.Host;
            if (!string.Equals(host, "github.com", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(host, "release-assets.githubusercontent.com", StringComparison.OrdinalIgnoreCase) &&
                !host.EndsWith(".githubusercontent.com", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("ダウンロード先が信頼できるホストではありません: " + host);
        }

        /// <summary>
        /// 最新リリース JSON からアセットのダウンロード URL を解決する。
        /// exactName が指定された場合は完全一致、suffixMatch が指定された場合は
        /// 「BlockWhiz-Setup-」で始まり suffixMatch で終わる名前に一致させる。
        /// 返り値は https://github.com/.../releases/download/... の URL。
        /// sha256 にはアセットの digest（"sha256:<hex>"）から取り出した hex が入る。
        /// digest の無いアセットは照合できないため候補から除外する。
        /// 見つからない場合は null。
        /// </summary>
        private string ResolveLatestAssetUrl(string exactName, string suffixMatch, out string sha256)
        {
            sha256 = null;
            string json = _latestReleaseJson;
            if (string.IsNullOrEmpty(json))
            {
                try
                {
                    json = FetchLatestBlockWhizReleaseJson();
                }
                catch { return null; }
            }
            if (string.IsNullOrEmpty(json)) return null;

            const string nameMarker = "\"name\":\"";
            const string urlMarker = "\"browser_download_url\":\"";
            const string digestMarker = "\"digest\":\"";
            int pos = 0;
            while (true)
            {
                int nameIdx = json.IndexOf(nameMarker, pos, StringComparison.Ordinal);
                if (nameIdx < 0) return null;
                int nameStart = nameIdx + nameMarker.Length;
                int nameEnd = json.IndexOf('"', nameStart);
                if (nameEnd < 0) return null;
                string assetName = json.Substring(nameStart, nameEnd - nameStart);
                int nextName = json.IndexOf(nameMarker, nameEnd, StringComparison.Ordinal);
                int segmentEnd = nextName < 0 ? json.Length : nextName;
                int urlIdx = json.IndexOf(urlMarker, nameEnd, StringComparison.Ordinal);
                if (urlIdx >= 0 && urlIdx < segmentEnd)
                {
                    bool match = exactName != null
                        ? string.Equals(assetName, exactName, StringComparison.OrdinalIgnoreCase)
                        : assetName.StartsWith("BlockWhiz-Setup-", StringComparison.OrdinalIgnoreCase) &&
                          assetName.EndsWith(suffixMatch, StringComparison.OrdinalIgnoreCase);
                    if (match)
                    {
                        int urlStart = urlIdx + urlMarker.Length;
                        int urlEnd = json.IndexOf('"', urlStart);
                        if (urlEnd < 0) return null;
                        string url = json.Substring(urlStart, urlEnd - urlStart);
                        if (url.StartsWith("https://github.com/", StringComparison.OrdinalIgnoreCase) &&
                            url.IndexOf("/releases/download/", StringComparison.OrdinalIgnoreCase) >= 0)
                        {
                            // digest は browser_download_url より後に出ることが多いが、
                            // フィールド順に依存しないようアセット区間全体から探す。
                            string candidate = null;
                            int digestIdx = json.IndexOf(digestMarker, nameEnd, StringComparison.Ordinal);
                            if (digestIdx >= 0 && digestIdx < segmentEnd)
                            {
                                int digestStart = digestIdx + digestMarker.Length;
                                int digestEnd = json.IndexOf('"', digestStart);
                                if (digestEnd > digestStart && digestEnd <= segmentEnd)
                                    candidate = ParseSha256Digest(json.Substring(digestStart, digestEnd - digestStart));
                            }
                            if (candidate != null)
                            {
                                sha256 = candidate;
                                return url;
                            }
                            // digest が無いアセットは照合できないため次の候補を探す
                        }
                    }
                }
                pos = nameEnd;
            }
        }

        /// <summary>
        /// 現行リリースには app_payload.zip が存在しないため、
        /// 公式 NSIS インストーラー（BlockWhiz-Setup-*-win-x64.exe）を
        /// ダウンロードして起動し、新バージョンのインストールをユーザーに委ねる。
        /// </summary>
        private void HandoffToOfficialInstaller(string installerUrl, string installerSha256)
        {
            string installerPath = Path.Combine(Path.GetTempPath(),
                "BlockWhiz-Setup-" + Guid.NewGuid().ToString("N") + ".exe");
            Invoke(new Action(delegate { _txtLog.AppendText(UITexts.Get(_lang, "Downloading") + " (installer)\r\n"); }));
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(installerUrl);
            req.UserAgent = "CraftMateSetup";
            req.Timeout = 600000;
            req.ReadWriteTimeout = 120000;
            using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
            {
            ValidateDownloadResponse(res);
            using (Stream s = res.GetResponseStream())
            using (FileStream fs = new FileStream(installerPath, FileMode.Create, FileAccess.Write))
            {
                byte[] buf = new byte[65536];
                int len;
                long total = res.ContentLength;
                long received = 0;
                int lastPct = -1;
                while ((len = s.Read(buf, 0, buf.Length)) > 0)
                {
                    fs.Write(buf, 0, len);
                    received += len;
                    if (total > 0)
                    {
                        int pct = (int)(received * 100 / total);
                        if (pct >= lastPct + 5)
                        {
                            lastPct = pct;
                            Invoke(new Action(delegate {
                                _progressBar.Value = Math.Min(99, pct);
                                _txtLog.AppendText("  " + pct + "%\r\n");
                            }));
                        }
                    }
                }
            }
            }
            // GitHub API の digest と SHA-256 を照合してから実行する
            VerifySha256(installerPath, installerSha256);
            // PE 実行ファイル（MZ シグネチャ）であることを検証
            using (FileStream fs = File.OpenRead(installerPath))
            {
                int b0 = fs.ReadByte(), b1 = fs.ReadByte();
                if (b0 != 'M' || b1 != 'Z')
                {
                    try { File.Delete(installerPath); } catch { }
                    throw new InvalidDataException("ダウンロードしたインストーラーが不正です。");
                }
            }
            Invoke(new Action(delegate {
                _lblStatus.Text = _lang == "ja" ? "インストーラーを起動しています..." : "Launching installer...";
                _progressBar.Value = 100;
                _txtLog.AppendText(">>> " + (_lang == "ja"
                    ? "新しいバージョンのインストーラーを起動します。"
                    : "Launching the new version installer.") + "\r\n");
            }));
            try
            {
                System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(installerPath)
                {
                    UseShellExecute = true
                });
            }
            catch (Exception ex)
            {
                throw new IOException("インストーラーを起動できませんでした: " + ex.Message +
                    " (" + installerPath + ")");
            }
            Invoke(new Action(delegate {
                _lblStatus.Text = _lang == "ja" ? "インストール完了" : "Installation Complete";
                _txtLog.AppendText(">>> " + (_lang == "ja"
                    ? "新しいバージョンのインストーラーが起動しました。インストール完了後に BlockWhiz を起動してください。このウィンドウは閉じて構いません。"
                    : "The new version installer has been launched. Start BlockWhiz after installation completes. You can close this window.") + "\r\n");
            }));
        }

        private void DoInstall()
        {
            try
            {
                string installRoot = _txtPath.Text.Trim();
                if (string.IsNullOrEmpty(installRoot))
                {
                    throw new InvalidOperationException("Choose an installation base folder.");
                }
                installRoot = Path.GetFullPath(installRoot);
                string folderName = Path.GetFileName(installRoot.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar));
                string target = string.Equals(folderName, "CraftMate", StringComparison.OrdinalIgnoreCase)
                    ? installRoot
                    : Path.Combine(installRoot, "CraftMate");
                Directory.CreateDirectory(target);

                // 最新リリースのアセットからダウンロード対象を解決する。
                // 1) app_payload.zip … 旧レイアウト向け ZIP（旧リリースのみ存在）
                // 2) BlockWhiz-Setup-*-win-x64.exe … 現行リリースの公式インストーラー
                //    （ダウンロードして起動し、新バージョンのインストールを委ねる）
                // どちらも無い場合は分かりやすいエラーで手動更新へ誘導する。
                string payloadSha256;
                string payloadUrl = ResolveLatestAssetUrl("app_payload.zip", null, out payloadSha256);
                if (payloadUrl == null)
                {
                    string installerSha256;
                    string installerUrl = ResolveLatestAssetUrl(null, "-win-x64.exe", out installerSha256);
                    if (installerUrl != null)
                    {
                        HandoffToOfficialInstaller(installerUrl, installerSha256);
                        return;
                    }
                    Invoke(new Action(delegate {
                        _lblStatus.Text = _lang == "ja" ? "エラー" : "Error";
                        _txtLog.AppendText(">>> " + (_lang == "ja"
                            ? "このリリースには自動インストール用パッケージがありません。https://github.com/kurageno8156-lgtm/blockwhiz/releases から手動でインストールしてください。"
                            : "This release has no automatic install package. Please install manually from https://github.com/kurageno8156-lgtm/blockwhiz/releases") + "\r\n");
                    }));
                    return;
                }

                string tempZip = Path.GetTempFileName();

                Invoke(new Action(delegate { _txtLog.AppendText(UITexts.Get(_lang, "Downloading") + "\r\n"); }));

                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(payloadUrl);
                req.UserAgent = "CraftMateSetup";
                using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                {
                ValidateDownloadResponse(res);
                using (Stream s = res.GetResponseStream())
                using (FileStream fs = new FileStream(tempZip, FileMode.Create, FileAccess.Write))
                {
                    byte[] buf = new byte[8192];
                    int len;
                    while ((len = s.Read(buf, 0, buf.Length)) > 0) fs.Write(buf, 0, len);
                }
                }
                // GitHub API の digest と SHA-256 を照合してから展開する
                VerifySha256(tempZip, payloadSha256);

                Invoke(new Action(delegate { _txtLog.AppendText(UITexts.Get(_lang, "Extracting") + "\r\n"); }));

                using (ZipArchive archive = ZipFile.OpenRead(tempZip))
                {
                    int total = archive.Entries.Count;
                    int count = 0;
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        string dest = Path.Combine(target, entry.FullName);
                        if (!string.IsNullOrEmpty(entry.Name))
                        {
                            Directory.CreateDirectory(Path.GetDirectoryName(dest));
                            entry.ExtractToFile(dest, true);
                            count++;
                            int pct = (int)((count / (double)total) * 100);
                            Invoke(new Action(delegate {
                                _progressBar.Value = pct;
                                _txtLog.AppendText("  " + entry.Name + "\r\n");
                            }));
                        }
                    }
                }
                File.Delete(tempZip);
                InstallEmbeddedUninstaller(target);
                EnsureLauncherFiles(target);
                string updaterExecutable = Path.Combine(target, "CraftMate_Updater.exe");
                if (!File.Exists(updaterExecutable))
                {
                    throw new FileNotFoundException("The updater was not included in the installation package.", updaterExecutable);
                }

                try
                {
                    string desktopDirectory = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                    string programsDirectory = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                    string startMenuFolder = Path.Combine(programsDirectory, "BlockWhiz");
                    Directory.CreateDirectory(startMenuFolder);
                    string executable = Path.Combine(target, "CraftMate.exe");

                    Invoke(new Action(delegate { _txtLog.AppendText(UITexts.Get(_lang, "CreatingShortcuts") + "\r\n"); }));

                    // 旧バージョンの CraftMate 名ショートカットを除去してから BlockWhiz 名で作成する
                    foreach (string legacy in new string[] { "CraftMate.lnk", "CraftMate Updater.lnk", "CraftMate 画面共有ビューア.lnk" })
                    {
                        try { File.Delete(Path.Combine(desktopDirectory, legacy)); } catch { }
                        try { File.Delete(Path.Combine(startMenuFolder, legacy)); } catch { }
                    }
                    try { Directory.Delete(Path.Combine(programsDirectory, "CraftMate"), true); } catch { }

                    CreateShortcut(Path.Combine(desktopDirectory, "BlockWhiz.lnk"), executable, target);
                    CreateShortcut(Path.Combine(startMenuFolder, "BlockWhiz.lnk"), executable, target);
                    CreateShortcut(Path.Combine(startMenuFolder, "BlockWhiz Updater.lnk"), updaterExecutable, target);
                    string screenViewerExecutable = Path.Combine(target, "CraftMate_ScreenViewer.exe");
                    if (File.Exists(screenViewerExecutable))
                    {
                        CreateShortcut(Path.Combine(startMenuFolder, "BlockWhiz 画面共有ビューア.lnk"), screenViewerExecutable, target);
                    }

                    Invoke(new Action(delegate { _txtLog.AppendText(UITexts.Get(_lang, "ShortcutsCreated") + "\r\n"); }));
                }
                catch (Exception shortcutError)
                {
                    Invoke(new Action(delegate { _txtLog.AppendText("Shortcut creation warning: " + shortcutError.Message + "\r\n"); }));
                }

                // =====================================================
                // Windowsの「インストールされているアプリ」に登録
                // =====================================================
                try
                {
                    string uninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\CraftMate";
                    using (RegistryKey key = Registry.CurrentUser.CreateSubKey(uninstallKey))
                    {
                        if (key == null)
                        {
                            throw new InvalidOperationException("Could not create the BlockWhiz uninstall registry key.");
                        }

                        string uninstaller = Path.Combine(target, "Uninstall.exe");
                        string iconPath = Path.Combine(target, "public", "app.ico");
                        long sizeBytes = 0;
                        try
                        {
                            foreach (FileInfo file in new DirectoryInfo(target).GetFiles("*", SearchOption.AllDirectories))
                            {
                                sizeBytes += file.Length;
                            }
                        }
                        catch (Exception sizeError)
                        {
                            Invoke(new Action(delegate { _txtLog.AppendText("Size estimate warning: " + sizeError.Message + "\r\n"); }));
                        }

                        int estimatedSizeKb = (int)Math.Min(int.MaxValue, Math.Ceiling(sizeBytes / 1024.0));
                        key.SetValue("DisplayName", "BlockWhiz - Minecraft AI Agent", RegistryValueKind.String);
                        key.SetValue("DisplayVersion", CurrentVersion, RegistryValueKind.String);
                        key.SetValue("Publisher", "BlockWhiz Team", RegistryValueKind.String);
                        key.SetValue("InstallLocation", target, RegistryValueKind.String);
                        key.SetValue("UninstallString", "\"" + uninstaller + "\"", RegistryValueKind.String);
                        key.SetValue("DisplayIcon", iconPath, RegistryValueKind.String);
                        key.SetValue("EstimatedSize", estimatedSizeKb, RegistryValueKind.DWord);
                        key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                        key.SetValue("NoRepair", 1, RegistryValueKind.DWord);

                        // Stale registrations may have hidden the app from Windows Settings.
                        key.DeleteValue("SystemComponent", false);
                        key.Flush();
                    }
                }
                catch (Exception ex) {
                    // レジストリ登録失敗は致命的ではないので、ログに出すだけ
                    Invoke(new Action(delegate { _txtLog.AppendText("Registry error: " + ex.Message + "\r\n"); }));
                }

                bool launchAfterInstall = false;
                Invoke(new Action(delegate {
                    _lblStatus.Text = _lang == "ja" ? "インストール完了" : "Installation Complete";
                    _progressBar.Value = 100;
                    _txtLog.AppendText(">>> " + UITexts.Get(_lang, "Completed") + "\r\n");

                    if (_chkLaunch.Checked)
                    {
                        DialogResult answer = MessageBox.Show(
                            this,
                            "BlockWhizのインストールが完了しました。OKを押すとアプリを起動します。",
                            "BlockWhiz",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information);
                        launchAfterInstall = answer == DialogResult.OK;
                    }
                    else
                    {
                        MessageBox.Show(
                            UITexts.Get(_lang, "Completed"),
                            "BlockWhiz",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Information);
                    }
                }));

                if (launchAfterInstall)
                {
                    Invoke(new Action(delegate { _txtLog.AppendText(">>> Starting local dashboard server...\r\n"); }));
                    StartInstalledDashboard(target);
                    Invoke(new Action(delegate { _txtLog.AppendText(">>> Dashboard opened.\r\n"); }));
                }

                Invoke(new Action(delegate { Application.Exit(); }));
                Environment.Exit(0);
            }
            catch (Exception ex)
            {
                Invoke(new Action(delegate { MessageBox.Show("Error: " + ex.Message); }));
            }
            finally
            {
                Invoke(new Action(delegate { _btnInstall.Enabled = true; }));
            }
        }

        // 展開後にランチャー実行ファイルが揃っているか確認し、欠けていれば補完する。
        // 古いペイロードや部分的な展開で Launcher.exe / CraftMate.exe が無いと
        // デスクトップショートカットから起動できなくなるため。
        private static void EnsureLauncherFiles(string target)
        {
            string launcherPath = Path.Combine(target, "Launcher.exe");
            string craftMatePath = Path.Combine(target, "CraftMate.exe");
            bool hasLauncher = File.Exists(launcherPath);
            bool hasCraftMate = File.Exists(craftMatePath);

            if (hasLauncher && !hasCraftMate)
            {
                File.Copy(launcherPath, craftMatePath, true);
            }
            else if (hasCraftMate && !hasLauncher)
            {
                File.Copy(craftMatePath, launcherPath, true);
            }
            else if (!hasLauncher && !hasCraftMate)
            {
                throw new FileNotFoundException("Launcher.exe / CraftMate.exe がインストールパッケージに含まれていません。");
            }
        }

        private static void StartInstalledDashboard(string targetDirectory)
        {
            string nodePath = Path.Combine(targetDirectory, "node.exe");
            string entryPoint = Path.Combine(targetDirectory, "dist", "index.js");
            string launcherPath = Path.Combine(targetDirectory, "CraftMate.exe");
            if (!File.Exists(nodePath) || !File.Exists(entryPoint) || !File.Exists(launcherPath))
            {
                throw new FileNotFoundException("The installed dashboard runtime is incomplete.");
            }

            // 起動失敗の原因追跡用にサーバーの stdout/stderr をログへ保存する。
            // webServer 側の debugLog は秘密値をマスクするが、stdout には
            // APIキー等は出力されない設計のためそのまま記録してよい。
            string serverLogPath = Path.Combine(Path.GetTempPath(), "CraftMate_server.log");

            System.Diagnostics.Process serverProcess = null;
            if (!IsDashboardReady())
            {
                // ポート3000が既に使用中の場合は原因を記録する
                // （別アプリが占有しているとサーバーは EADDRINUSE でリトライを続ける）。
                if (IsPortListening(3000))
                {
                    try { File.AppendAllText(serverLogPath, "[Setup] Port 3000 is already in use by another process before dashboard start.\r\n"); } catch { }
                }

                System.Diagnostics.ProcessStartInfo serverInfo = new System.Diagnostics.ProcessStartInfo();
                serverInfo.FileName = nodePath;
                serverInfo.Arguments = "\"dist\\index.js\"";
                serverInfo.WorkingDirectory = targetDirectory;
                serverInfo.UseShellExecute = false;
                serverInfo.CreateNoWindow = true;
                serverInfo.WindowStyle = System.Diagnostics.ProcessWindowStyle.Hidden;
                serverInfo.RedirectStandardOutput = true;
                serverInfo.RedirectStandardError = true;
                serverProcess = System.Diagnostics.Process.Start(serverInfo);
                if (serverProcess == null)
                {
                    throw new InvalidOperationException("Could not start the local dashboard server.");
                }
                serverProcess.OutputDataReceived += delegate(object s, System.Diagnostics.DataReceivedEventArgs e) { AppendServerLog(serverLogPath, e.Data); };
                serverProcess.ErrorDataReceived += delegate(object s, System.Diagnostics.DataReceivedEventArgs e) { AppendServerLog(serverLogPath, e.Data); };
                serverProcess.BeginOutputReadLine();
                serverProcess.BeginErrorReadLine();
            }

            // 初回起動は DB 生成・ネイティブモジュール読込・ウイルススキャンで
            // 時間がかかることがあるため最大120秒待機する（Launcher.cs と同等）。
            // プロセスが早期終了した場合は待たずに失敗とする。
            bool ready = false;
            DateTime deadline = DateTime.UtcNow.AddSeconds(120);
            while (DateTime.UtcNow < deadline)
            {
                if (IsDashboardReady())
                {
                    ready = true;
                    break;
                }
                if (serverProcess != null)
                {
                    try
                    {
                        if (serverProcess.HasExited)
                        {
                            try { File.AppendAllText(serverLogPath, "[Setup] Server process exited early with code " + serverProcess.ExitCode + ".\r\n"); } catch { }
                            throw new InvalidOperationException(
                                "The dashboard server exited during startup (exit code " + serverProcess.ExitCode + "). " +
                                "Log: " + serverLogPath);
                        }
                    }
                    catch (InvalidOperationException) { throw; }
                    catch { }
                }
                Thread.Sleep(1000);
            }

            if (!ready)
            {
                // タイムアウト: インストール自体は成功しているため、
                // 「起動に失敗した」こととログの場所を明示して区別する。
                try { File.AppendAllText(serverLogPath, "[Setup] Dashboard did not become ready within 120 seconds.\r\n"); } catch { }
                throw new InvalidOperationException(
                    "BlockWhiz のインストールは完了しましたが、ダッシュボードサーバーの起動が120秒以内に完了しませんでした。\r\n" +
                    "初回起動は時間がかかる場合があります。もう一度アプリを起動してください。\r\n" +
                    "詳細ログ: " + serverLogPath);
            }

            System.Diagnostics.ProcessStartInfo launcherInfo = new System.Diagnostics.ProcessStartInfo(launcherPath);
            launcherInfo.WorkingDirectory = targetDirectory;
            launcherInfo.UseShellExecute = true;
            System.Diagnostics.Process.Start(launcherInfo);
        }

        private static void AppendServerLog(string logPath, string line)
        {
            if (line == null) return;
            try { File.AppendAllText(logPath, line + "\r\n"); } catch { }
        }

        private static bool IsPortListening(int port)
        {
            try
            {
                System.Net.Sockets.TcpClient client = new System.Net.Sockets.TcpClient();
                client.Connect("127.0.0.1", port);
                client.Close();
                return true;
            }
            catch
            {
                return false;
            }
        }

        private static bool IsDashboardReady()
        {
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create("http://localhost:3000/api/status");
                request.Timeout = 500;
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    return response.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string workingDirectory)
        {
            targetPath = Path.GetFullPath(targetPath);
            workingDirectory = Path.GetFullPath(workingDirectory);
            if (!File.Exists(targetPath))
            {
                throw new FileNotFoundException("CraftMate.exe was not found for the shortcut.", targetPath);
            }
            if (!Directory.Exists(workingDirectory))
            {
                throw new DirectoryNotFoundException("The CraftMate installation folder was not found.");
            }

            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null)
            {
                throw new InvalidOperationException("Windows Script Host is unavailable.");
            }

            object shell = Activator.CreateInstance(shellType);
            object shortcut = null;
            try
            {
                shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type shortcutType = shortcut.GetType();
                shortcutType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetPath });
                shortcutType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { workingDirectory });
                shortcutType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { "BlockWhiz - Minecraft AI Agent" });
                shortcutType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { Path.Combine(workingDirectory, "public", "app.ico") + ",0" });
                shortcutType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
            }
            finally
            {
                if (shortcut != null && Marshal.IsComObject(shortcut)) Marshal.ReleaseComObject(shortcut);
                if (Marshal.IsComObject(shell)) Marshal.ReleaseComObject(shell);
            }
        }

        private static void InstallEmbeddedUninstaller(string targetDirectory)
        {
            using (Stream resource = System.Reflection.Assembly.GetExecutingAssembly().GetManifestResourceStream("CraftMate.Uninstall.exe"))
            {
                if (resource == null)
                {
                    throw new InvalidOperationException("The uninstaller is missing from the setup package.");
                }

                string uninstallerPath = Path.Combine(targetDirectory, "Uninstall.exe");
                using (FileStream output = new FileStream(uninstallerPath, FileMode.Create, FileAccess.Write))
                {
                    resource.CopyTo(output);
                }
            }
        }
    }

    // =================================================================
    // プログラムのエントリーポイント
    // =================================================================
    static class Program
    {
        // .NET Framework 4.x の既定 SecurityProtocol は TLS 1.0 までのため、
        // GitHub (TLS 1.2 必須) への HTTPS 通信前に明示的に有効化する。
        // SchUseStrongCrypto レジストリや OS の TLS 設定には依存しない。
        private static void EnsureTls12()
        {
            try
            {
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            }
            catch
            {
                // Tls12 が未定義のランタイムでは何もしない（通信時に既存の既定値を使用）
            }
        }

        [STAThread]
        static void Main()
        {
            EnsureTls12();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            Application.Run(new InstallerApplicationContext());
        }
    }

    internal sealed class InstallerApplicationContext : ApplicationContext
    {
        private string _language = "en";

        public InstallerApplicationContext()
        {
            ShowLanguageForm();
        }

        private void ShowLanguageForm()
        {
            LanguageForm form = new LanguageForm();
            form.FormClosed += delegate
            {
                DialogResult result = form.DialogResult;
                if (result == DialogResult.OK)
                {
                    _language = form.SelectedLanguage;
                }
                form.Dispose();

                if (result == DialogResult.OK)
                {
                    ShowTermsForm();
                }
                else
                {
                    ExitThread();
                }
            };
            form.Show();
        }

        private void ShowTermsForm()
        {
            TermsForm form = new TermsForm(_language);
            form.FormClosed += delegate
            {
                DialogResult result = form.DialogResult;
                form.Dispose();

                if (result == DialogResult.OK)
                {
                    ShowInstallerForm();
                }
                else
                {
                    ExitThread();
                }
            };
            form.Show();
        }

        private void ShowInstallerForm()
        {
            InstallerForm form = new InstallerForm(_language);
            MainForm = form;
            form.Show();
        }
    }
}
