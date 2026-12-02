# Guarda e lê as chaves do coletor no Gerenciador de Credenciais do Windows
# (Painel de Controle → Gerenciador de Credenciais → Credenciais da Web → "GestaoApostas/...").
# O próprio Windows criptografa, só para este usuário. Nada disso vai para arquivo, repositório, Firestore ou GitHub.
# Precisa do Windows PowerShell 5.1 (powershell.exe), que já vem no Windows.

$null = [Windows.Security.Credentials.PasswordVault, Windows.Security.Credentials, ContentType = WindowsRuntime]

function Get-GestaoCofre { New-Object Windows.Security.Credentials.PasswordVault }

# Devolve @{ Usuario; Segredo } ou $null se ainda não foi guardado.
function Read-GestaoSegredo([string]$Nome) {
    $cofre = Get-GestaoCofre
    try { $c = @($cofre.FindAllByResource("GestaoApostas/$Nome"))[0] } catch { return $null }
    $c.RetrievePassword()
    return @{ Usuario = $c.UserName; Segredo = $c.Password }
}

function Remove-GestaoSegredo([string]$Nome) {
    $cofre = Get-GestaoCofre
    try { $usuarios = @($cofre.FindAllByResource("GestaoApostas/$Nome") | ForEach-Object { $_.UserName }) } catch { return }
    foreach ($u in $usuarios) {
        $cofre.Remove((New-Object Windows.Security.Credentials.PasswordCredential("GestaoApostas/$Nome", $u, 'x')))
    }
}

function Save-GestaoSegredo([string]$Nome, [string]$Usuario, [securestring]$Segredo) {
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Segredo)
    try { $texto = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr).Trim() }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    if (-not $texto) { throw 'vazio' }
    Remove-GestaoSegredo $Nome
    (Get-GestaoCofre).Add((New-Object Windows.Security.Credentials.PasswordCredential("GestaoApostas/$Nome", $Usuario, $texto)))
}
