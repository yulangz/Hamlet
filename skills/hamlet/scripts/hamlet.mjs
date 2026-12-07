#!/usr/bin/env node
import { readFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { loadProfile, installProjectTools } from './profile.mjs'
import { homedir } from 'node:os'
import { join } from 'node:path'

async function main() {
    const [command = 'start'] = process.argv.slice(2)
    if (command === 'runner' || command === 'hub') {
        const executable = join(homedir(), '.local', 'bin', 'hamlet-' + command)
        const child = spawnSync(executable, process.argv.slice(3), { stdio: 'inherit' })
        if (child.error) throw child.error
        process.exitCode = child.status ?? 1
        return
    }
    const url = (process.env.HAMLET_API_URL || 'http://127.0.0.1:3006').replace(/\/$/, '')
    if (command === '--help' || command === 'help') {
        console.log('hamlet start [--profile FILE --main-dir DIR] | send [--session ID] [--id KEY] < message.txt | status | hub | runner\nOpen the main assistant or check Hamlet Hub health.')
        return
    }
    if (command === 'status') {
        const response = await fetch(url + '/health')
        if (!response.ok) throw new Error('Hamlet Hub unavailable')
        console.log(await response.text())
        return
    }
    if (!['start', 'ui', 'send'].includes(command)) throw new Error('Unknown Hamlet command: ' + command)
    const { values } = parseArgs({ args: process.argv.slice(3), options: {
        profile: { type: 'string' }, 'main-dir': { type: 'string' }, session: { type: 'string' }, id: { type: 'string' }
    } })
    const file = values.profile ?? process.env.HAMLET_PROFILE
    const profile = await loadProfile(file)
    if (file && !values.session) {
        const directory = values['main-dir'] ?? process.env.HAMLET_MAIN_DIRECTORY
        if (profile.tools.length && !directory) throw new Error('Set --main-dir to the main agent project for custom MCP servers')
        if (directory) await installProjectTools(directory, profile.tools)
    }
    let accessToken = process.env.CLI_API_TOKEN
    if (!accessToken) {
        const path = join(process.env.HAMLET_HOME || join(homedir(), '.hamlet'), 'settings.json')
        accessToken = JSON.parse(await readFile(path, 'utf8')).cliApiToken
    }
    if (!accessToken) throw new Error('Set CLI_API_TOKEN for your Hamlet Hub')
    const auth = await fetch(url + '/api/auth', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ accessToken })
    })
    if (!auth.ok) throw new Error('Hamlet Hub authentication failed')
    const { token } = await auth.json()
    async function post(path, body) {
        const response = await fetch(url + path, {
            method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        })
        if (!response.ok) throw new Error('Hamlet request failed: ' + response.status + ' ' + path)
        return response.json()
    }
    const session = values.session ?? (await post('/api/hamlet/main', {
        timezone: process.env.HAMLET_USER_TIMEZONE || undefined, prompt: profile.prompt
    })).agent_id
    if (command === 'send') {
        const chunks = []
        for await (const chunk of process.stdin) chunks.push(chunk)
        const text = Buffer.concat(chunks).toString('utf8')
        if (!text.trim()) throw new Error('Expected a user message on stdin')
        const path = '/api/sessions/' + encodeURIComponent(session) + '/messages'
        const localId = values.id
        if (localId) {
            const state = await post(path + '/queued-state', { localIds: [localId] })
            if (state.indeterminateLocalIds.includes(localId)) throw new Error('Delivery is indeterminate: ' + localId)
            if (state.queuedLocalIds.includes(localId) || state.invokedLocalMessages.some(m => m.localId === localId)) {
                console.log(JSON.stringify({ok: true, localId})); return
            }
        }
        const result = await post(path, {text, localId, deliveryMode: 'queue'})
        if (result.ok !== true) throw new Error('Hub did not acknowledge user input')
        console.log(JSON.stringify(result))
        return
    }
    console.log(url + '/sessions/' + session)
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
