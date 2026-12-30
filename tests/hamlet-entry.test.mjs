import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

test('owner opens the Hub session and a doorbell rings only its bound endpoint', async (t) => {
    const requests = []
    const server = createServer(async (req, res) => {
        let body = ''
        for await (const chunk of req) body += chunk
        requests.push([req.url, req.headers.authorization, JSON.parse(body)])
        const replies = {
            '/api/auth': { token: 'owner-jwt' },
            '/api/hamlet/main': { agent_id: 'main-id' },
            '/hamlet/ring': { event_id: 1 }
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(replies[req.url]))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => server.close())
    const url = 'http://127.0.0.1:' + server.address().port
    const run = (name, args, env) => promisify(execFile)(process.execPath, [
        fileURLToPath(new URL('../bin/' + name, import.meta.url)), ...args
    ], { env: { ...process.env, ...env } })
    const owner = { HAMLET_API_URL: url, CLI_API_TOKEN: 'owner-token', TZ: 'UTC', HAMLET_USER_TIMEZONE: '' }
    const main = await run('hamlet.js', ['start'], owner)
    await run('hamlet.js', ['start'], { ...owner, HAMLET_USER_TIMEZONE: 'Asia/Shanghai' })
    assert.equal(main.stdout.trim(), url + '/sessions/main-id')
    await run('doorbell.js', ['ring', '--prompt', 'job finished', '--dedup-key', 'job-1'], {
        DOORBELL_URL: url + '/hamlet/ring', DOORBELL_TOKEN: 'bell-token'
    })
    assert.deepEqual(requests, [
        ['/api/auth', undefined, { accessToken: 'owner-token' }],
        ['/api/hamlet/main', 'Bearer owner-jwt', {}],
        ['/api/auth', undefined, { accessToken: 'owner-token' }],
        ['/api/hamlet/main', 'Bearer owner-jwt', { timezone: 'Asia/Shanghai' }],
        ['/hamlet/ring', 'Bearer bell-token', { prompt: 'job finished', dedup_key: 'job-1' }]
    ])
})

test('owner skill runs after being installed outside the checkout', async (t) => {
    const { cp, mkdtemp, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = await mkdtemp(join(tmpdir(), 'hamlet-owner-skill-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await cp(new URL('../skills/hamlet/', import.meta.url), dir, { recursive: true })
    const { stdout } = await promisify(execFile)(join(dir, 'scripts', 'hamlet'), ['help'], { cwd: tmpdir() })
    assert.match(stdout, /hamlet start/)
})

test('profile supplies initial prompt, project tools and retryable stdin input', async (t) => {
    const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const { spawn } = await import('node:child_process')
    const dir = await mkdtemp(join(tmpdir(), 'hamlet-profile-'))
    t.after(() => rm(dir, {recursive: true, force: true}))
    const file = join(dir, 'profile.json')
    await writeFile(join(dir, 'prompt.md'), 'Example assistant')
    await writeFile(file, JSON.stringify({ mainPrompt: 'prompt.md', mcpServers: {
        reports: { command: './server', args: ['--stdio'], envVars: ['REPORTS_HOME'] }
    } }))
    const calls = []
    let accepted = false
    const server = createServer(async (req, res) => {
        let data = ''
        for await (const chunk of req) data += chunk
        calls.push([req.url, JSON.parse(data)])
        const answers = {
            '/api/auth': {token: 'jwt'}, '/api/hamlet/main': {agent_id: 'main'},
            '/api/sessions/main/messages/queued-state': {queuedLocalIds: accepted ? ['same'] : [], indeterminateLocalIds: [], invokedLocalMessages: []},
            '/api/sessions/main/messages': {ok: true}
        }
        if (req.url === '/api/sessions/main/messages') accepted = true
        res.end(JSON.stringify(answers[req.url]))
    })
    server.listen(0, '127.0.0.1'); await once(server, 'listening')
    t.after(() => server.close())
    async function run(args, text = '') {
        const p = spawn(process.execPath, [fileURLToPath(new URL('../bin/hamlet.js', import.meta.url)), ...args], {
            env: {...process.env, HAMLET_API_URL: 'http://127.0.0.1:' + server.address().port, CLI_API_TOKEN: 'owner', HAMLET_USER_TIMEZONE: ''}
        })
        p.stdin.end(text)
        const [status] = await once(p, 'close')
        assert.equal(status, 0)
    }
    await run(['start', '--profile', file, '--main-dir', dir])
    assert.match(await readFile(join(dir, '.codex/config.toml'), 'utf8'), /\[mcp_servers\.reports\]/)
    assert.match(await readFile(join(dir, '.codex/config.toml'), 'utf8'), /env_vars = \["REPORTS_HOME"\]/)
    assert.deepEqual(calls.at(-1), ['/api/hamlet/main', {prompt: 'Example assistant'}])
    for (let i = 0; i < 2; i++) await run(['send', '--session', 'main', '--id', 'same'], 'first\nsecond')
    assert.deepEqual(calls.filter(([path]) => path.endsWith('/messages')), [
        ['/api/sessions/main/messages', {text: 'first\nsecond', localId: 'same', deliveryMode: 'queue'}]
    ])
})

for (const agent of ['dsh', 'kimi']) {
    test(agent + ' launches only the requested remote workspace and reports runner refusal', async (t) => {
        const requests = []
        let failed = false
        let flavor = agent
        const server = createServer(async (req, res) => {
            let body = ''
            for await (const chunk of req) body += chunk
            requests.push([req.url, req.headers.authorization, body ? JSON.parse(body) : null])
            if (req.url === '/api/sessions/harness' && req.method === 'GET') {
                return res.end(JSON.stringify({ session: { id: 'harness', metadata: { flavor } } }))
            }
            if (req.url === '/api/auth') return res.end(JSON.stringify({ token: 'jwt' }))
            res.end(JSON.stringify(failed
                ? { type: 'error', message: 'ACP server unavailable' }
                : { type: 'success', sessionId: 'harness' }))
        })
        server.listen(0, '127.0.0.1')
        await once(server, 'listening')
        t.after(() => server.close())
        const url = 'http://127.0.0.1:' + server.address().port
        const run = (...args) => promisify(execFile)(process.execPath, [
            fileURLToPath(new URL('../bin/hamlet.js', import.meta.url)), agent, ...args
        ], { env: { ...process.env, HAMLET_API_URL: url, CLI_API_TOKEN: 'owner', HAMLET_PROFILE: '/missing/profile.json' } })
        await assert.rejects(run('--machine', 'm'), new RegExp('Usage: hamlet ' + agent))
        assert.equal(requests.length, 0)
        const args = ['--machine', 'm', '--directory', '/path with spaces']
        const result = await run(...args)
        assert.equal(result.stdout.trim(), url + '/sessions/harness')
        assert.deepEqual(requests, [
            ['/api/auth', undefined, { accessToken: 'owner' }],
            ['/api/machines/m/spawn', 'Bearer jwt', { directory: '/path with spaces', agent, startingMode: 'remote' }],
            ['/api/sessions/harness', 'Bearer jwt', null]
        ])
        flavor = 'codex'
        await assert.rejects(run(...args), new RegExp('Cannot confirm ' + agent + ' for session harness'))
        failed = true
        await assert.rejects(run(...args), /ACP server unavailable/)
        assert.equal(requests.length, 8)
    })
}
