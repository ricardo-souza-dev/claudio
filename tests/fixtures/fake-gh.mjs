// Stands in for the GitHub CLI in tests, recording how it was called.
import { appendFileSync, readFileSync } from 'node:fs'

const args = process.argv.slice(2)
if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify(args)}\n`)

const has = (...words) => words.every((word, index) => args[index] === word)
const value = (flag) => args[args.indexOf(flag) + 1]
const print = (data) => console.log(JSON.stringify(data))
const SHA = process.env.FAKE_GH_SHA || 'abc1234def5678abc1234def5678abc1234def56'

const run = (id, extra) => ({
  databaseId: id,
  workflowName: 'CI',
  displayTitle: 'Corrige o login',
  status: 'completed',
  conclusion: 'failure',
  headBranch: process.env.FAKE_GH_BRANCH || 'principal',
  headSha: SHA,
  url: `https://github.com/a/b/actions/runs/${id}`,
  event: 'push',
  createdAt: '2026-12-09T10:00:00Z',
  ...extra
})
const RUNS = [
  run(901),
  // An older run of the same workflow: only the newest one shows.
  run(900, { conclusion: 'success', createdAt: '2026-12-08T10:00:00Z' }),
  run(902, { workflowName: 'Deploy', status: 'in_progress', conclusion: '', createdAt: '2026-12-09T09:00:00Z' })
]

const DIFF = `diff --git a/src/login.ts b/src/login.ts
index 1111111..2222222 100644
--- a/src/login.ts
+++ b/src/login.ts
@@ -1,4 +1,5 @@
 export function login(email: string) {
-  if (!email.includes('@')) return false
+  const clean = email.trim()
+  if (!clean.includes('@')) return false
   return true
 }
diff --git a/README.md b/README.md
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/README.md
@@ -0,0 +1,2 @@
+# Login
+Como entrar.
`

if (process.env.FAKE_GH_FAIL && args[1] === 'list') {
  console.error('To get started with GitHub CLI, please run:  gh auth login')
  process.exit(4)
}

if (has('pr', 'list')) {
  print([
    {
      number: 42, title: 'Corrige o login', headRefName: 'corrige-login', url: 'https://github.com/a/b/pull/42', author: { login: 'ana' }, isDraft: false, reviewDecision: 'APPROVED',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS' }]
    },
    {
      number: 43, title: 'Rascunho do painel', headRefName: 'painel', url: 'https://github.com/a/b/pull/43', author: { login: 'bia' }, isDraft: true, reviewDecision: '',
      statusCheckRollup: [{ __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'FAILURE' }, { __typename: 'StatusContext', state: 'PENDING' }]
    }
  ])
} else if (has('pr', 'create')) {
  console.log('https://github.com/a/b/pull/44')
} else if (has('pr', 'checkout')) {
  process.exit(0)
} else if (has('pr', 'view')) {
  print({ number: Number(args[2]), title: 'Corrige o login', body: 'Troca a validação do e-mail.', url: `https://github.com/a/b/pull/${args[2]}`, author: { login: 'ana' }, baseRefName: 'principal', headRefName: 'corrige-login', headRefOid: SHA, state: 'OPEN' })
} else if (has('pr', 'diff')) {
  process.stdout.write(DIFF)
} else if (has('run', 'list')) {
  print(RUNS.map((entry) => ({ ...entry, headBranch: value('--branch') })))
} else if (has('run', 'view') && args.includes('--log-failed')) {
  const at = (seconds) => `2026-12-09T10:01:0${seconds}.0000000Z`
  process.stdout.write([
    `test\tRun npm test\t${at(0)} ##[group]Run npm test`,
    `test\tRun npm test\t${at(0)} npm test`,
    `test\tRun npm test\t${at(1)} ##[endgroup]`,
    `test\tRun npm test\t${at(2)} \u001b[31mFAIL\u001b[39m tests/soma.test.ts`,
    `test\tRun npm test\t${at(2)}   expected 4, received 5`,
    `test\tRun npm test\t${at(3)} ##[error]Process completed with exit code 1.`,
    ''
  ].join('\n'))
} else if (has('run', 'view')) {
  print(RUNS.find((entry) => String(entry.databaseId) === args[2]) ?? run(Number(args[2])))
} else if (has('issue', 'list')) {
  print([
    { number: 12, title: 'Login falha com acentuação', url: 'https://github.com/a/b/issues/12', author: { login: 'ana' }, labels: [{ name: 'bug' }], updatedAt: '2026-12-09T08:00:00Z' },
    { number: 15, title: 'Documentar o painel', url: 'https://github.com/a/b/issues/15', author: { login: 'bia' }, labels: [], updatedAt: '2026-12-08T08:00:00Z' }
  ])
} else if (has('issue', 'view')) {
  print({
    number: Number(args[2]),
    title: 'Login falha com acentuação',
    body: 'O login recusa e-mails com acento.\n\nPasso a passo:\n1. Digite josé@exemplo.com',
    url: `https://github.com/a/b/issues/${args[2]}`,
    author: { login: 'ana' },
    labels: [{ name: 'bug' }],
    updatedAt: '2026-12-09T08:00:00Z',
    comments: [{ author: { login: 'bia' }, body: 'Acontece no Safari também.', createdAt: '2026-12-09T09:00:00Z' }]
  })
} else if (has('api') && args.some((arg) => /^repos\/\{owner\}\/\{repo\}\/pulls\/\d+\/comments/.test(arg))) {
  print([{ id: 7001, path: 'src/login.ts', line: 3, side: 'RIGHT', body: 'Por que trim aqui?', user: { login: 'bia' }, created_at: '2026-12-09T09:30:00Z', html_url: 'https://github.com/a/b/pull/42#discussion_r7001' }])
} else if (has('api') && args.some((arg) => /^repos\/\{owner\}\/\{repo\}\/pulls\/\d+\/reviews$/.test(arg))) {
  const payload = readFileSync(0, 'utf8')
  if (process.env.FAKE_GH_LOG) appendFileSync(process.env.FAKE_GH_LOG, `${JSON.stringify({ stdin: JSON.parse(payload) })}\n`)
  print({ id: 1, html_url: 'https://github.com/a/b/pull/42#pullrequestreview-1' })
} else {
  console.error(`unexpected: ${args.join(' ')}`)
  process.exit(1)
}
