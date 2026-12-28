import assert from 'node:assert/strict'
import { test } from 'vitest'
import { ApiError, createTimeoutFetch, REQUEST_TIMEOUT_MS, shouldRetryQuery } from './api'

test('REQUEST_TIMEOUT_MS matches the 15s auth client timeout', () => {
  assert.equal(REQUEST_TIMEOUT_MS, 15_000)
})

test('shouldRetryQuery skips deterministic 4xx ApiError responses', () => {
  for (const status of [400, 401, 403, 404, 405, 409, 413, 415, 422, 429]) {
    assert.equal(shouldRetryQuery(0, new ApiError('err', 'msg', status)), false, `status ${status}`)
  }
})

test('shouldRetryQuery retries network, 408, 5xx, and unknown errors once', () => {
  assert.equal(shouldRetryQuery(0, new ApiError('network', 'offline', 0)), true)
  assert.equal(shouldRetryQuery(0, new ApiError('timeout', 'request timeout', 408)), true)
  assert.equal(shouldRetryQuery(0, new ApiError('internal', 'boom', 500)), true)
  assert.equal(shouldRetryQuery(0, new ApiError('bad_gateway', 'bad gateway', 502)), true)
  assert.equal(shouldRetryQuery(0, new ApiError('gateway', 'down', 503)), true)
  assert.equal(shouldRetryQuery(0, new TypeError('Failed to fetch')), true)

  assert.equal(shouldRetryQuery(1, new ApiError('network', 'offline', 0)), false)
  assert.equal(shouldRetryQuery(1, new ApiError('timeout', 'request timeout', 408)), false)
  assert.equal(shouldRetryQuery(1, new ApiError('internal', 'boom', 500)), false)
  assert.equal(shouldRetryQuery(2, new Error('still failing')), false)
})

test('createTimeoutFetch aborts hanging requests at timeout', async () => {
  const fetchWithShortTimeout = createTimeoutFetch(30, (_input, init) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })
  })

  await assert.rejects(fetchWithShortTimeout('https://app.test/hang'), (err: Error) => {
    assert.equal(err.name, 'TimeoutError')
    return true
  })
})

test('createTimeoutFetch composes caller AbortSignal from init and Request', async () => {
  const hangFetch: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
    })
  const fetchWithTimeout = createTimeoutFetch(5_000, hangFetch)

  const initController = new AbortController()
  const initPromise = fetchWithTimeout('https://app.test/slow', { signal: initController.signal })
  initController.abort(new DOMException('cancelled', 'AbortError'))
  await assert.rejects(initPromise, (err: Error) => {
    assert.equal(err.name, 'AbortError')
    return true
  })

  const reqController = new AbortController()
  const reqPromise = fetchWithTimeout(new Request('https://app.test/slow', { signal: reqController.signal }))
  reqController.abort(new DOMException('request-cancelled', 'AbortError'))
  await assert.rejects(reqPromise, (err: Error) => {
    assert.equal(err.name, 'AbortError')
    return true
  })
})
