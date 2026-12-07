import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

export async function loadProfile(file) {
    if (!file) return {}
    const root = dirname(resolve(file))
    const spec = JSON.parse(await readFile(file, 'utf8'))
    const prompt = spec.mainPrompt ? await readFile(resolve(root, spec.mainPrompt), 'utf8') : undefined
    if (prompt !== undefined && !prompt.trim()) throw new Error('Empty main prompt')
    const tools = []
    for (const [name, server] of Object.entries(spec.mcpServers ?? {})) {
        if (!/^[a-zA-Z0-9_-]+$/.test(name) || name === 'hamlet') throw new Error('Invalid custom MCP server name')
        const args = server.args ?? []
        if (typeof server.command !== 'string' || !server.command || !Array.isArray(args) ||
            !args.every(arg => typeof arg === 'string')) throw new Error('Expected a stdio MCP command and string arguments')
        const envVars = server.envVars ?? []
        if (!Array.isArray(envVars) || !envVars.every(name => typeof name === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(name))) {
            throw new Error('Expected environment variable names for MCP server ' + name)
        }
        const cwd = resolve(root, server.cwd ?? '.')
        const command = server.command.includes('/') && !isAbsolute(server.command) ? resolve(cwd, server.command) : server.command
        tools.push({ name, command, args, cwd, envVars })
    }
    return { prompt, tools }
}

// Install before the Hub creates the first thread, in its trusted project directory.
// Refuse to replace settings owned by the operator.
export async function installProjectTools(directory, tools) {
    const folder = join(directory, '.codex')
    const file = join(folder, 'config.toml')
    const marker = '# Managed by Hamlet assistant profile\n'
    const quote = JSON.stringify
    const content = marker + tools.map(({name, command, args, cwd, envVars}) =>
        `[mcp_servers.${name}]\ncommand = ${quote(command)}\nargs = [${args.map(x => quote(x)).join(', ')}]\ncwd = ${quote(cwd)}\nenv_vars = [${envVars.map(x => quote(x)).join(', ')}]\n`
    ).join('\n')
    let current
    try { current = await readFile(file, 'utf8') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (current === content || (!tools.length && current === undefined)) return
    if (current !== undefined && !current.startsWith(marker)) throw new Error('Existing project config is not managed by Hamlet: ' + file)
    await mkdir(folder, { recursive: true })
    const temporary = file + '.' + randomUUID()
    await writeFile(temporary, content, { mode: 0o600 })
    await rename(temporary, file)
}
