// Renders a page to an MP4, splitting the frames over several browsers.
//   node record.mjs rose.html rose.mp4 18 /path/to/ffmpeg     page, film, seconds, ffmpeg
//   node record.mjs index.html tulips.mp4 15 /path/to/ffmpeg late-night-radio.mp3 178.8     with a song, from 178.8 s in
//   node record.mjs rose.html --stills dir 0.5 1.5 9          single frames
import { spawn } from 'node:child_process'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const [page, out, ...rest] = process.argv.slice(2), FPS = 30
async function open() {
  const dir = mkdtempSync(join(tmpdir(), 'flower-'))
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', '--hide-scrollbars', '--no-first-run', '--user-data-dir=' + dir, 'about:blank'])
  const base = await new Promise((ok, no) => { let b = ''; chrome.stderr.on('data', d => { b += d; const m = b.match(/ws:\/\/([^/]+)\//); if (m) ok(m[1]) }); chrome.on('exit', () => no(Error(b))) })
  const tab = (await (await fetch(`http://${base}/json`)).json()).find(t => t.type === 'page')
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r)
  let id = 0; const wait = new Map()
  ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id) { wait.get(m.id)(m.result ?? m); wait.delete(m.id) } else if (m.method === 'Runtime.exceptionThrown') console.error(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text) }
  const send = (method, params = {}) => new Promise(r => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
  const run = async x => (await send('Runtime.evaluate', { expression: x, awaitPromise: true, returnByValue: true })).result?.value
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', { width: 540, height: 960, deviceScaleFactor: 2, mobile: false })
  await send('Page.navigate', { url: new URL(page + '?rec', import.meta.url).href })
  let ok; for (let i = 0; i < 100 && !(ok = await run('window.ready')); i++) await new Promise(r => setTimeout(r, 100))
  if (!ok) { chrome.kill(); throw Error('page never became ready') }
  const shot = async (t, format) => {
    await run(`new Promise(r=>requestAnimationFrame(()=>{seek(${t});requestAnimationFrame(r)}))`)
    return Buffer.from((await send('Page.captureScreenshot', { format, quality: format === 'jpeg' ? 97 : undefined })).data, 'base64')
  }
  return { run, shot, close: () => new Promise(r => { chrome.on('exit', () => { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); r() }); chrome.kill() }) }
}
if (out === '--stills') {
  const [dir, ...times] = rest, b = await open(); mkdirSync(dir, { recursive: true })
  for (const t of times) writeFileSync(join(dir, `t${t.padStart(5, '0')}.png`), await b.shot(+t, 'png'))
  await b.close()
} else {
  const total = Math.round(rest[0] * FPS), tmp = mkdtempSync(join(tmpdir(), 'frames-')), WORKERS = 3
  let next = 0, sound = []
  await Promise.all(Array.from({ length: WORKERS }, async (_, w) => {
    const b = await open()
    if (w === 0 && await b.run('typeof soundtrack') === 'function') {
      writeFileSync(join(tmp, 'a.wav'), Buffer.from(await b.run('soundtrack()'), 'base64')); console.log('sound peak', await b.run('peak'))
      sound = ['-i', join(tmp, 'a.wav'), '-c:a', 'aac', '-b:a', '160k']
    }
    for (let f; (f = next++) < total;) writeFileSync(join(tmp, `${String(f).padStart(5, '0')}.jpg`), await b.shot(f / FPS, 'jpeg'))
    await b.close()
  }))
  if (rest[2]) {                            // the song, under the page's own sounds if it has any
    const own = sound.slice(0, 2), n = own.length ? 2 : 1, fade = `[${n}:a]afade=t=in:d=0.4,afade=t=out:st=${rest[0] - 1.8}:d=1.8`
    sound = [...own, '-ss', rest[3] || '0', '-t', rest[0], '-i', rest[2], '-filter_complex', own.length ? `${fade}[s];[1:a]aformat=channel_layouts=stereo[o];[s][o]amix=normalize=0:duration=longest,alimiter=limit=0.95[a]` : `${fade}[a]`,
      '-map', '0:v', '-map', '[a]', '-c:a', 'aac', '-b:a', '192k', '-t', rest[0]]
  }
  const code = await new Promise(r => spawn(rest[1] || 'ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '' + FPS, '-i', join(tmp, '%05d.jpg'), ...sound, '-vf', 'scale=out_color_matrix=bt709:out_range=tv,format=yuv420p',
    '-c:v', 'libx264', '-crf', '16', '-preset', 'medium', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', out], { stdio: 'inherit' }).on('exit', r))
  rmSync(tmp, { recursive: true }); process.exitCode = code
}
