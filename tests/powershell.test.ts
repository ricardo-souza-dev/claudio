import { describe, expect, it } from 'vitest'
import { statusLines, translateForPowerShell, translateForTerminal } from '../src/shared/powershell'

const script = (command: string) => translateForPowerShell(command).script

describe('bash escrito por modelos, traduzido para o Windows PowerShell 5.1', () => {
  it('leaves PowerShell and plain commands exactly as written', () => {
    for (const command of [
      'npm test',
      'Get-ChildItem -Recurse | Select-String "TODO"',
      'npm run build; if ($LASTEXITCODE -ne 0) { exit 1 }',
      '$env:CI = "1"; npm test',
      'node -e "process.exit(3)" # fim',
      'git log --oneline -5 2>&1'
    ]) {
      expect(translateForPowerShell(command)).toEqual({ script: command, setsStatus: false, changed: false })
    }
  })

  it('turns && and || into checks of the last status, as bash runs them', () => {
    expect(script('cd app && npm install')).toBe(
      ['$global:LASTEXITCODE = $null', 'cd app', '$claudioOk = $?', 'if ($claudioOk) {', '$global:LASTEXITCODE = $null', 'npm install', '$claudioOk = $?', '}'].join('\n')
    )
    // (a && b) || c: c runs when either one failed.
    expect(script('npm test && echo ok || echo falhou')).toBe(
      [
        '$global:LASTEXITCODE = $null', 'npm test', '$claudioOk = $?',
        'if ($claudioOk) {', '$global:LASTEXITCODE = $null', 'echo ok', '$claudioOk = $?', '}',
        'if (-not $claudioOk) {', '$global:LASTEXITCODE = $null', 'echo falhou', '$claudioOk = $?', '}'
      ].join('\n')
    )
    expect(translateForPowerShell('a && b').setsStatus).toBe(true)
  })

  it('reads a program’s exit code, not $?, when its stderr is redirected', () => {
    // Windows PowerShell sets $? to false when a program writes to a redirected stderr, even on exit 0.
    expect(script('git fetch 2>/dev/null && git status')).toBe(
      [
        '$global:LASTEXITCODE = $null', 'git fetch 2>$null', '$claudioOk = $?', 'if ($null -ne $LASTEXITCODE) { $claudioOk = $LASTEXITCODE -eq 0 }',
        'if ($claudioOk) {', '$global:LASTEXITCODE = $null', 'git status', '$claudioOk = $?', '}'
      ].join('\n')
    )
    expect(statusLines('npm run build 2>&1')).toHaveLength(2)
    expect(statusLines('npm run build *> build.log')).toHaveLength(2)
    expect(statusLines('npm run build > build.log')).toEqual(['$claudioOk = $?'])
    expect(translateForTerminal('git fetch 2>/dev/null && git status')).toContain('$LASTEXITCODE -eq 0')
  })

  it('treats `|| true` as ignoring the failure', () => {
    expect(script('rm -r dist || true')).toBe(['$global:LASTEXITCODE = $null', 'rm -r dist', '$claudioOk = $?', 'if (-not $claudioOk) {', '$claudioOk = $true', '}'].join('\n'))
  })

  it('keeps ; and new lines as separate commands around a chain', () => {
    const translated = translateForPowerShell('cd app; npm ci && npm test; echo fim')
    expect(translated.script).toBe(
      ['cd app;', '$global:LASTEXITCODE = $null', 'npm ci', '$claudioOk = $?', 'if ($claudioOk) {', '$global:LASTEXITCODE = $null', 'npm test', '$claudioOk = $?', '}', ' echo fim'].join('\n')
    )
    // The last command is plain, so its status is read after the script.
    expect(translated.setsStatus).toBe(false)
    expect(translateForPowerShell('npm ci &&\n  npm test\n').setsStatus).toBe(true)
  })

  it('never touches what is inside quotes, comments or blocks', () => {
    for (const command of [
      'git commit -m "build && test"',
      "echo 'a || b'",
      "echo 'it''s && fine'",
      'echo "say `"hi`" && go"',
      'echo "ano $(Get-Date -Format "yyyy") && depois"',
      'echo pronto # depois: npm test && npm run build',
      '<# a && b #> echo ok',
      'if ($ok) { npm test && npm run build }',
      'cmd /c "npm ci && npm test"'
    ]) {
      expect(translateForPowerShell(command).changed, command).toBe(false)
    }
  })

  it('sends redirections to /dev/null to $null', () => {
    expect(script('git rev-parse HEAD 2>/dev/null')).toBe('git rev-parse HEAD 2>$null')
    expect(script('npm ci > /dev/null 2>&1')).toBe('npm ci >$null 2>&1')
    expect(script('npm ci &>/dev/null')).toBe('npm ci *>$null')
    expect(script('npm ci >>/dev/null')).toBe('npm ci >>$null')
    expect(translateForPowerShell('echo "2>/dev/null"').changed).toBe(false)
    expect(translateForPowerShell('cat /dev/null').changed).toBe(false)
  })

  it('joins a line that bash continues with a backslash', () => {
    expect(script('docker run \\\n  -p 80:80 \\\n  web')).toBe('docker run   -p 80:80   web')
    // A Windows path ending a line is not a continuation.
    expect(translateForPowerShell('cd C:\\projetos\\\nnpm test').changed).toBe(false)
  })

  it('leaves alone what it cannot read with certainty', () => {
    for (const command of [
      'echo "sem fim && npm test',
      'npm test &&',
      '&& npm test',
      'npm ci && && npm test',
      'if ($x) { npm test && echo ok',
      "$texto = @'\nnpm ci && npm test\n'@"
    ]) {
      expect(translateForPowerShell(command), command).toEqual({ script: command, setsStatus: false, changed: false })
    }
  })

  it('writes short lines for a person’s terminal', () => {
    expect(translateForTerminal('cd app && npm install && npm run dev')).toBe('cd app; if ($?) { npm install; if ($?) { npm run dev } }')
    expect(translateForTerminal('npm test || echo falhou')).toBe('npm test; if (-not $?) { echo falhou }')
    expect(translateForTerminal('npm ci 2>/dev/null\nnpm test')).toBe('npm ci 2>$null\nnpm test')
    expect(translateForTerminal('npm test')).toBe('npm test')
    // Mixed chains need the status kept between steps.
    expect(translateForTerminal('npm test && echo ok || echo falhou')).toContain('if (-not $claudioOk) {')
  })
})
