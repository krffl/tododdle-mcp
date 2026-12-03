import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, open, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { uploadWithTus } from '../dist/tus-upload.js'

const session = {
  endpoint: 'https://video.example/tusupload',
  headers: { AuthorizationSignature: 'sig', AuthorizationExpire: '1900000000', LibraryId: 'lib', VideoId: 'vid' },
  metadata: { filetype: 'video/mp4', title: 'teaser.mp4' },
}

async function withFile(content, run) {
  const directory = await mkdtemp(join(tmpdir(), 'tododdle-tus-test-'))
  const filePath = join(directory, 'teaser.mp4')
  await writeFile(filePath, content)
  const file = await open(filePath, 'r')
  try {
    return await run(file)
  } finally {
    await file.close()
    await rm(directory, { recursive: true, force: true })
  }
}

/** A fake TUS server that records requests and stores the bytes it accepts. */
function tusServer({ patchFailures = [], location = '/tusupload/abc' } = {}) {
  const requests = []
  let stored = Buffer.alloc(0)
  const fetch = async (url, init) => {
    const headers = init.headers
    requests.push({ url: String(url), method: init.method, headers })
    if (init.method === 'POST') {
      return new Response(null, { status: 201, headers: { location } })
    }
    if (init.method === 'HEAD') {
      return new Response(null, { status: 200, headers: { 'upload-offset': String(stored.length) } })
    }
    const failure = patchFailures.shift()
    if (failure === 'network') throw new TypeError('fetch failed')
    if (failure) return new Response(null, { status: failure })
    assert.equal(Number(headers['Upload-Offset']), stored.length)
    stored = Buffer.concat([stored, Buffer.from(init.body)])
    return new Response(null, { status: 204, headers: { 'upload-offset': String(stored.length) } })
  }
  return { fetch, requests, stored: () => stored.toString() }
}

test('creates a TUS upload and sends the file in chunks with the signed headers', async () => {
  const server = tusServer()
  await withFile('0123456789', file => uploadWithTus(session, file, 10, { chunkBytes: 4, fetch: server.fetch }))

  assert.equal(server.stored(), '0123456789')
  const [create, ...patches] = server.requests
  assert.equal(create.method, 'POST')
  assert.equal(create.headers['Tus-Resumable'], '1.0.0')
  assert.equal(create.headers['Upload-Length'], '10')
  assert.equal(create.headers.AuthorizationSignature, 'sig')
  assert.equal(
    create.headers['Upload-Metadata'],
    `filetype ${Buffer.from('video/mp4').toString('base64')},title ${Buffer.from('teaser.mp4').toString('base64')}`,
  )
  assert.deepEqual(patches.map(request => request.headers['Upload-Offset']), ['0', '4', '8'])
  assert.ok(patches.every(request => request.url === 'https://video.example/tusupload/abc'))
  assert.ok(patches.every(request => request.headers.VideoId === 'vid'))
})

test('resumes from the server offset after a failed chunk', async () => {
  const server = tusServer({ patchFailures: [undefined, 502, 'network'] })
  await withFile('0123456789', file =>
    uploadWithTus(session, file, 10, { chunkBytes: 4, fetch: server.fetch, retryDelayMs: 0 }))

  assert.equal(server.stored(), '0123456789')
  assert.equal(server.requests.filter(request => request.method === 'HEAD').length, 2)
})

test('stops at once on a rejected chunk and after too many failures', async () => {
  await withFile('0123456789', async file => {
    const rejected = tusServer({ patchFailures: [403] })
    await assert.rejects(
      uploadWithTus(session, file, 10, { chunkBytes: 4, fetch: rejected.fetch, retryDelayMs: 0 }),
      /while sending data \(403\)/,
    )
    assert.equal(rejected.requests.filter(request => request.method === 'PATCH').length, 1)

    const flaky = tusServer({ patchFailures: [503, 503, 503] })
    await assert.rejects(
      uploadWithTus(session, file, 10, { chunkBytes: 4, fetch: flaky.fetch, retryDelayMs: 0, maxAttempts: 3 }),
      /\(503\)/,
    )
  })
})

test('refuses to send the signed headers anywhere but the upload service', async () => {
  await withFile('0123', async file => {
    await assert.rejects(
      uploadWithTus({ ...session, endpoint: 'http://video.example/tusupload' }, file, 4, { fetch: tusServer().fetch }),
      /must use HTTPS/,
    )
    const elsewhere = tusServer({ location: 'https://evil.example/upload' })
    await assert.rejects(uploadWithTus(session, file, 4, { fetch: elsewhere.fetch }), /another host/)
    assert.equal(elsewhere.requests.length, 1)
  })
})

test('reports a create failure and a missing location', async () => {
  await withFile('0123', async file => {
    await assert.rejects(
      uploadWithTus(session, file, 4, { fetch: async () => new Response(null, { status: 401 }) }),
      /while starting \(401\)/,
    )
    await assert.rejects(
      uploadWithTus(session, file, 4, { fetch: async () => new Response(null, { status: 201 }) }),
      /no location/,
    )
  })
})

test('rejects an offset the server could not have accepted', async () => {
  await withFile('0123', async file => {
    const fetch = async (_url, init) => init.method === 'POST'
      ? new Response(null, { status: 201, headers: { location: '/tusupload/abc' } })
      : new Response(null, { status: 204, headers: { 'upload-offset': '99' } })
    await assert.rejects(
      uploadWithTus(session, file, 4, { fetch, retryDelayMs: 0, maxAttempts: 1 }),
      /invalid offset/,
    )
  })
})

test('fails when the file is shorter than the declared size', async () => {
  await withFile('01', async file => {
    await assert.rejects(
      uploadWithTus(session, file, 4, { fetch: tusServer().fetch, retryDelayMs: 0, maxAttempts: 1 }),
      /became shorter/,
    )
  })
})
