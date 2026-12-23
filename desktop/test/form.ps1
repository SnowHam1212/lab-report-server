Add-Type -AssemblyName System.Windows.Forms
$f = New-Object Windows.Forms.Form
$f.Text = "実験ログ テスト"
$f.TopMost = $true
# 操作しているように見せる（離席と判定されないようにする）
$t = New-Object Windows.Forms.Timer
$t.Interval = 5000
$t.Add_Tick({ $f.Activate(); [Windows.Forms.SendKeys]::SendWait("{F15}") })
$t.Start()
$f.Add_Shown({ $f.Activate() })
[void]$f.ShowDialog()
