import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [java, lib, root] = process.argv.slice(2);
const rootUri = pathToFileURL(resolve(root)).href;
const file = join(root, 'app/src/main/java/example/klsrepro/Probe.kt');
const uri = pathToFileURL(resolve(file)).href;
const source = readFileSync(file, 'utf8');
const child = spawn(java, [
  '-DkotlinLanguageServer.version=1.3.13', '-classpath', join(lib, '*'), 'org.javacs.kt.MainKt',
], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
let buffer = Buffer.alloc(0);
let done = false;
const timer = setTimeout(() => finish(new Error('Timed out waiting for Kotlin publishDiagnostics')), 120_000);
function finish(error) {
  if (done) return;
  done = true;
  clearTimeout(timer);
  child.kill();
  if (error) { console.error(error); process.exitCode = 1; }
}
function send(message) {
  const body = JSON.stringify({ jsonrpc: '2.0', ...message });
  child.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body);
}
function receive(message) {
  if (message.id === 1 && !message.method) {
    if (message.error) { finish(new Error(JSON.stringify(message.error))); return; }
    console.log('initialize responded');
    send({ method: 'initialized', params: {} });
    send({ method: 'textDocument/didOpen', params: { textDocument: {
      uri, languageId: 'kotlin', version: 1, text: source,
    } } });
  } else if (message.method === 'textDocument/publishDiagnostics'
      && decodeURIComponent(message.params.uri).toLowerCase() === decodeURIComponent(uri).toLowerCase()) {
    const errors = message.params.diagnostics.filter(d => d.severity === 1);
    console.log(JSON.stringify(errors.map(d => d.message)));
    if (!errors.some(d => d.message.includes('doesNotExist2297'))) return;
    const unexpected = errors.filter(d => !d.message.includes('doesNotExist2297'));
    finish(unexpected.length === 0 ? undefined : new Error('Unexpected Kotlin diagnostics: ' + JSON.stringify(unexpected)));
  } else if (message.method && message.id != null) {
    const result = message.method === 'workspace/configuration'
      ? message.params.items.map(() => ({})) : null;
    send({ id: message.id, result });
  }
}
child.on('error', finish);
child.stdin.on('error', finish);
child.on('exit', (code) => finish(new Error('Server exited before diagnostics: ' + code)));
child.stdout.on('data', (data) => {
  buffer = Buffer.concat([buffer, data]);
  while (true) {
    const boundary = buffer.indexOf('\r\n\r\n');
    if (boundary < 0) return;
    const match = /Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, boundary).toString());
    if (!match) { finish(new Error('Invalid LSP frame header')); return; }
    const end = boundary + 4 + Number(match[1]);
    if (buffer.length < end) return;
    receive(JSON.parse(buffer.subarray(boundary + 4, end).toString()));
    buffer = buffer.subarray(end);
  }
});
send({ id: 1, method: 'initialize', params: {
  processId: process.pid, rootUri,
  workspaceFolders: [{ uri: rootUri, name: 'kotlin-lsp-2297' }],
  capabilities: {},
} });
