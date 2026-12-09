param([string]$Manifest, [string]$Pst)
$ErrorActionPreference = 'Stop'
$items = Get-Content -LiteralPath $Manifest -Raw -Encoding UTF8 | ConvertFrom-Json
$ol = New-Object -ComObject Outlook.Application
$ns = $ol.GetNamespace('MAPI')
$ns.AddStoreEx($Pst, 3)
$root = $null
try {
$store = $ns.Stores | Where-Object { $_.FilePath -eq $Pst } | Select-Object -First 1
$root = $store.GetRootFolder()
$folders = @{ Inbox = $root.Folders.Add('Inbox'); Sent = $root.Folders.Add('Sent') }
$tag = 'http://schemas.microsoft.com/mapi/proptag/0x'
$n = 0; $bad = 0
foreach ($i in $items) {
  try {
    $m = $folders[$i.folder].Items.Add('IPM.Note')
    $pa = $m.PropertyAccessor
    $pa.SetProperty($tag + '0E070003', 1)
    $m.Subject = [string]$i.subject
    $m.To = [string]$i.to
    $m.CC = [string]$i.cc
    if ($i.html) { $m.HTMLBody = [string]$i.html } else { $m.Body = [string]$i.text }
    foreach ($p in @('0C1A001F', '0042001F')) { $pa.SetProperty($tag + $p, [string]$i.from) }
    foreach ($p in @('0C1F001F', '0065001F')) { $pa.SetProperty($tag + $p, [string]$i.email) }
    foreach ($p in @('0C1E001F', '0064001F')) { $pa.SetProperty($tag + $p, 'SMTP') }
    if ($i.date) {
      $d = ([datetime]$i.date).ToUniversalTime()
      $pa.SetProperty($tag + '00390040', $d)
      $pa.SetProperty($tag + '0E060040', $d)
    }
    foreach ($f in $i.atts) { [void]$m.Attachments.Add([string]$f) }
    $m.Save()
  } catch { $bad++ }
  $n++
  if ($n % 10 -eq 0 -or $n -eq @($items).Count) { Write-Output "P $n" }
}
Write-Output "F $bad"
} finally {
  try { if ($root) { $ns.RemoveStore($root) } } catch { }
}
