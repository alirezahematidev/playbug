import { readFileSync, writeFileSync } from 'node:fs'
// Stand-in backend for the demo. `mode.txt` lets us kill it mid-demo to prove
// that replay does not need it.
import { createServer } from 'node:http'

const dir = new URL('.', import.meta.url)
const modeFile = new URL('mode.txt', dir)
try {
  readFileSync(modeFile)
} catch {
  writeFileSync(modeFile, 'live')
}

createServer((req, res) => {
  const mode = readFileSync(modeFile, 'utf8').trim()
  res.setHeader('content-type', 'application/json')

  if (req.url.startsWith('/api/products')) {
    if (mode === 'dead') {
      res.writeHead(500)
      return res.end('{"error":"backend is down"}')
    }
    res.writeHead(200)
    return res.end(
      JSON.stringify({
        products: [
          { id: 1, name: 'Widget A', price: 1200 },
          { id: 2, name: 'Widget B', price: 800 },
          { id: 3, name: 'Gadget C', price: 4500 },
        ],
      }),
    )
  }

  if (req.url.startsWith('/api/checkout')) {
    res.writeHead(mode === 'dead' ? 502 : 200)
    return res.end(mode === 'dead' ? '{"error":"payment gateway timeout"}' : '{"ok":true,"order":"A-1042"}')
  }

  res.writeHead(404)
  res.end('{"error":"not found"}')
}).listen(5174, () => console.log('demo api on 5174'))
