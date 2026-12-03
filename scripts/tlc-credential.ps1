<#
tlc-credential.ps1 - Windows Credential Manager helper for tlc-mcp-server

Actions:
  set     popup dialog asking for TLC email + password, stores them in the
          Windows Credential Manager (CredWrite; DPAPI-protected, survives reboots)
  get     prints {"email":...,"password":...} JSON on stdout (used by the MCP server)
  delete  removes the stored entry

Stored target name: tlc-mcp:traillifeconnect.com
(visible under Control Panel -> Credential Manager -> Windows Credentials)

Examples:
  powershell -ExecutionPolicy Bypass -File .\scripts\tlc-credential.ps1 -Action set
  powershell -ExecutionPolicy Bypass -File .\scripts\tlc-credential.ps1 -Action get
  powershell -ExecutionPolicy Bypass -File .\scripts\tlc-credential.ps1 -Action delete
#>
param(
    [Parameter(Mandatory = $true)][ValidateSet('get', 'set', 'delete')][string]$Action,
    [string]$Target = 'tlc-mcp:traillifeconnect.com'
)

$ErrorActionPreference = 'Stop'

if (-not ('TlcWinCred' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;

public static class TlcWinCred {
    const int CRED_TYPE_GENERIC = 1;
    const int CRED_PERSIST_LOCAL_MACHINE = 2;

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct CREDENTIAL {
        public int Flags;
        public int Type;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetName;
        [MarshalAs(UnmanagedType.LPWStr)] public string Comment;
        public Int64 LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        [MarshalAs(UnmanagedType.LPWStr)] public string TargetAlias;
        [MarshalAs(UnmanagedType.LPWStr)] public string UserName;
    }

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CredWrite(ref CREDENTIAL credential, int flags);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CredRead(string target, int type, int flags, out IntPtr credentialPtr);

    [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CredDelete(string target, int type, int flags);

    [DllImport("advapi32.dll")]
    static extern void CredFree(IntPtr cred);

    public static bool Set(string target, string userName, string password, string comment) {
        byte[] blob = Encoding.Unicode.GetBytes(password);
        IntPtr blobPtr = Marshal.AllocHGlobal(blob.Length);
        try {
            Marshal.Copy(blob, 0, blobPtr, blob.Length);
            CREDENTIAL cred = new CREDENTIAL();
            cred.Type = CRED_TYPE_GENERIC;
            cred.TargetName = target;
            cred.UserName = userName;
            cred.Comment = comment;
            cred.CredentialBlobSize = blob.Length;
            cred.CredentialBlob = blobPtr;
            cred.Persist = CRED_PERSIST_LOCAL_MACHINE;
            return CredWrite(ref cred, 0);
        } finally {
            Marshal.FreeHGlobal(blobPtr);
        }
    }

    public static string[] Get(string target) {
        IntPtr ptr;
        if (!CredRead(target, CRED_TYPE_GENERIC, 0, out ptr)) return null;
        try {
            CREDENTIAL cred = (CREDENTIAL)Marshal.PtrToStructure(ptr, typeof(CREDENTIAL));
            string password = "";
            if (cred.CredentialBlob != IntPtr.Zero && cred.CredentialBlobSize > 0)
                password = Marshal.PtrToStringUni(cred.CredentialBlob, cred.CredentialBlobSize / 2);
            return new string[] { cred.UserName, password };
        } finally {
            CredFree(ptr);
        }
    }

    public static bool Delete(string target) {
        return CredDelete(target, CRED_TYPE_GENERIC, 0);
    }
}
'@
}

switch ($Action) {

    'get' {
        $res = [TlcWinCred]::Get($Target)
        if (-not $res) { [Console]::Error.WriteLine("no stored credential for $Target"); exit 2 }
        @{ email = $res[0]; password = $res[1] } | ConvertTo-Json -Compress
        exit 0
    }

    'set' {
        # WPF ShowDialog needs an STA thread (some PowerShell 7 consoles are MTA) -> re-exec
        $sta = $true
        try { $sta = (Get-Runspace -Id 1).ApartmentState -eq 'STA' } catch { }
        if (-not $sta) {
            & powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File $PSCommandPath -Action set -Target $Target
            exit $LASTEXITCODE
        }

        $existing = [TlcWinCred]::Get($Target)

        Add-Type -AssemblyName PresentationFramework
        $window = New-Object System.Windows.Window
        $window.Title = 'Trail Life Connect credentials'
        $window.Width = 480; $window.Height = 350
        $window.ResizeMode = 'NoResize'
        $window.WindowStartupLocation = [System.Windows.WindowStartupLocation]::CenterScreen

        $panel = New-Object System.Windows.Controls.StackPanel
        $panel.Margin = New-Object System.Windows.Thickness(14)

        $title = New-Object System.Windows.Controls.TextBlock
        $title.Text = 'Trail Life Connect credentials'
        $title.FontWeight = 'Bold'
        $title.Margin = New-Object System.Windows.Thickness(0,0,0,8)
        $panel.Children.Add($title)

        $note = New-Object System.Windows.Controls.TextBlock
        $note.Text = 'These are stored in the Windows Credential Manager, encrypted for your Windows account - not in the project folder.'
        $note.TextWrapping = 'Wrap'
        $note.Margin = New-Object System.Windows.Thickness(0,0,0,10)
        $panel.Children.Add($note)

        $lblEmail = New-Object System.Windows.Controls.TextBlock
        $lblEmail.Text = 'Email (TLC account):'
        $lblEmail.Margin = New-Object System.Windows.Thickness(0,0,0,2)
        $panel.Children.Add($lblEmail)

        $tbEmail = New-Object System.Windows.Controls.TextBox
        if ($existing) { $tbEmail.Text = $existing[0] }
        $panel.Children.Add($tbEmail)

        $lblPass = New-Object System.Windows.Controls.TextBlock
        $lblPass.Text = 'Password:'
        $lblPass.Margin = New-Object System.Windows.Thickness(0,8,0,2)
        $panel.Children.Add($lblPass)

        $pbPass = New-Object System.Windows.Controls.PasswordBox
        $panel.Children.Add($pbPass)

        $btnRow = New-Object System.Windows.Controls.StackPanel
        $btnRow.Orientation = 'Horizontal'
        $btnRow.HorizontalAlignment = 'Right'
        $btnRow.Margin = New-Object System.Windows.Thickness(0,16,0,0)

        $btnOk = New-Object System.Windows.Controls.Button
        $btnOk.Content = 'Save'; $btnOk.Width = 100; $btnOk.Height = 26
        $btnOk.Margin = New-Object System.Windows.Thickness(0,0,8,0)
        $btnOk.IsDefault = $true
        $btnOk.IsEnabled = $false

        $btnCancel = New-Object System.Windows.Controls.Button
        $btnCancel.Content = 'Cancel'; $btnCancel.Width = 100; $btnCancel.Height = 26
        $btnCancel.IsCancel = $true

        $btnRow.Children.Add($btnOk); $btnRow.Children.Add($btnCancel)
        $panel.Children.Add($btnRow)

        $window.Content = $panel
        $btnOk.Add_Click({ $window.DialogResult = $true })

        $check = {
            if ($tbEmail.Text -and $pbPass.Password) { $btnOk.IsEnabled = $true }
            else { $btnOk.IsEnabled = $false }
        }
        $tbEmail.Add_TextChanged($check)
        $pbPass.Add_PasswordChanged($check)

        $dialogOk = $window.ShowDialog()
        if (-not $dialogOk) { [Console]::Error.WriteLine('dialog cancelled'); exit 1 }

        $email = $tbEmail.Text.Trim()
        $pass = $pbPass.Password
        $pbPass = $null
        if (-not $email -or -not $pass) { [Console]::Error.WriteLine('email and password are both required'); exit 1 }

        if (-not [TlcWinCred]::Set($Target, $email, $pass, 'tlc-mcp-server (traillifeconnect.com)')) {
            [Console]::Error.WriteLine('CredWrite failed'); exit 1
        }
        Write-Host "[ok] stored credentials for $email under target '$Target' in Windows Credential Manager"
        exit 0
    }

    'delete' {
        $okDel = [TlcWinCred]::Delete($Target)
        if ($okDel) { Write-Host "[ok] removed stored credential for $Target"; exit 0 }
        Write-Host "[ok] nothing was stored for $Target"; exit 0
    }
}
