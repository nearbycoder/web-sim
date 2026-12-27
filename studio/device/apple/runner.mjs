// One request per process. A closed SSH channel cancels the build, including
// the interval between compilation and a requested device installation.
import makeStudioDeviceXcode from '../../../runtime/wasm/studio-device-xcode.mjs'
import { maxHeader, maxRequest } from './project.mjs'
import { runJob } from './xcode.mjs'

const core = makeStudioDeviceXcode({})
process.umask(0o077)
const controller = new AbortController()
const cancel = () => controller.abort()
for (const event of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.once(event, cancel)
process.stdin.once('end', cancel).once('error', cancel)
process.stdout.once('error', cancel)

function readRequest() {
  return new Promise((resolve, reject) => {
    const parts = []
    let size = 0
    const timer = setTimeout(cancel, 15000)
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    process.stdin.on('data', function receive(chunk) {
      size += chunk.length
      const end = chunk.indexOf(10)
      if (!core.valid_runner_request_chunk(size, maxRequest, end, chunk.length)) {
        reject(new Error('Invalid Apple runner request.'))
        return
      }
      parts.push(chunk)
      if (end < 0) return
      process.stdin.off('data', receive)
      clearTimeout(timer)
      resolve(Buffer.concat(parts).toString('utf8'))
    })
    timer.unref()
  })
}

let action, result
try {
  const job = JSON.parse(await readRequest())
  action = job.action
  result = await runJob(job, controller.signal)
} catch (error) {
  result = { error: error.message.slice(0, 4096) }
} finally {
  process.stdin.destroy()
}
if (!controller.signal.aborted) {
  const { bytes, ...info } = result
  const header = JSON.stringify({ version: 1, action, ...info, size: bytes?.length ?? 0 }) + '\n'
  if (!core.valid_runner_response_header_size(Buffer.byteLength(header), maxHeader))
    throw new Error('Apple runner response is too large.')
  process.stdout.write(header)
  process.stdout.end(bytes)
}
