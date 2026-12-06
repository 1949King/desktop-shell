# 多文件 OLE 拖拽：Electron 的 startDrag 只支持单文件，多选批量拖出交给这个脚本
# 用法：powershell -STA -File tools/dragmulti.ps1 -ListFile <json 数组文件>
param(
  [Parameter(Mandatory = $true)][string]$ListFile
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $ListFile)) { exit 2 }
$raw = Get-Content -LiteralPath $ListFile -Raw -Encoding UTF8
$files = @(ConvertFrom-Json $raw) | Where-Object { $_ -and (Test-Path -LiteralPath $_) }
if (-not $files -or $files.Count -eq 0) { exit 3 }

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

Add-Type -TypeDefinition @'
using System.Windows.Forms;

// 用不可见的 Control 承载拖拽循环：不需要显示窗口、不抢焦点
public class DeskShellDragger : Control
{
    public int Go(string[] files)
    {
        var data = new DataObject();
        data.SetData(DataFormats.FileDrop, files);
        DragDropEffects e = this.DoDragDrop(data, DragDropEffects.Copy);
        return (int)e;
    }
}
'@ -ReferencedAssemblies System.Windows.Forms, System.Drawing

$dragger = New-Object DeskShellDragger
# 强制创建窗口句柄（不可见）：DoDragDrop 需要有效的 Control 实例
$null = $dragger.Handle
$effect = $dragger.Go([string[]]$files)
Write-Output ("OK " + $effect + " n=" + $files.Count)
