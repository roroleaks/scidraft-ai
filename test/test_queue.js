// test_queue.js
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');

// ═══════════════════════════════════════════════════════════════
// TEST RUNNER
// ═══════════════════════════════════════════════════════════════
async function runTests() {
  const { AsyncRateLimitedQueue } = await import(
    pathToFileURL(path.join(__dirname, '../lib/search/fetchers.js')).href
  );
  console.log('--- STARTING ASYNC RATE LIMITED QUEUE TESTS ---');

  // Test 1: Minimum Delay Enforcement
  {
    console.log('\n[Test 1] Rate limit inter-request delay enforcement');
    const timestamps = [];
    const mockFetch = async () => {
      timestamps.push(Date.now());
      return { ok: true, status: 200, json: async () => ({}) };
    };

    const queue = new AsyncRateLimitedQueue({
      delays: { epmc: 100 },
      fetchImpl: mockFetch
    });

    const p1 = queue.fetchWithRateLimit('epmc', 'https://example.com/1');
    const p2 = queue.fetchWithRateLimit('epmc', 'https://example.com/2');
    const p3 = queue.fetchWithRateLimit('epmc', 'https://example.com/3');
    await Promise.all([p1, p2, p3]);

    const totalDuration = timestamps[2] - timestamps[0];
    console.log(`  EPMC 3 requests duration: ${totalDuration}ms (expected >= 200ms)`);
    assert(totalDuration >= 190, `Expected total duration >= 200ms, got ${totalDuration}ms`);

    // Verify configured delay settings
    const qUnauth = new AsyncRateLimitedQueue({ s2ApiKey: null });
    assert.strictEqual(qUnauth.delays.epmc, 150);
    assert.strictEqual(qUnauth.delays.s2, 1200);

    const qAuth = new AsyncRateLimitedQueue({ s2ApiKey: 'test-key' });
    assert.strictEqual(qAuth.delays.s2, 200);
    console.log('  ✔ Delays configured correctly: EPMC=150ms, S2 unauth=1200ms, S2 auth=200ms');
  }

  // Test 2: Exponential Backoff with Jitter
  {
    console.log('\n[Test 2] Exponential backoff with jitter on HTTP 429');
    let callCount = 0;
    const mock429Fetch = async () => {
      callCount++;
      if (callCount < 3) {
        return {
          ok: false,
          status: 429,
          headers: { get: (h) => null }
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true })
      };
    };

    const queue = new AsyncRateLimitedQueue({
      delays: { epmc: 30 },
      maxRetries: 3,
      fetchImpl: mock429Fetch
    });

    const base = 100;
    const testQueue = new AsyncRateLimitedQueue({ delays: { default: base }, s2ApiKey: 'auth' });
    for (let attempt = 0; attempt < 3; attempt++) {
      const wait = testQueue.calculateBackoff('default', attempt);
      const minExpected = base * Math.pow(2, attempt);
      const maxExpected = minExpected + 200;
      assert(wait >= minExpected && wait <= maxExpected + 1,
        `Attempt ${attempt} backoff ${wait} outside [${minExpected}, ${maxExpected}]`);
    }
    console.log('  ✔ Exponential backoff formula (base * 2^attempt + jitter) verified');

    const res = await queue.fetchWithRateLimit('epmc', 'https://example.com/test');
    assert.strictEqual(callCount, 3, 'Should have retried twice after two 429s and succeeded on 3rd attempt');
    assert.strictEqual(res.status, 200);
    console.log('  ✔ HTTP 429 retry succeeded on 3rd attempt');
  }

  // Test 3: Parse 'Retry-After' Header (Seconds & Date)
  {
    console.log('\n[Test 3] Parsing Retry-After header');
    const queue = new AsyncRateLimitedQueue();

    const resSec = { headers: { get: (h) => (h === 'Retry-After' ? '3' : null) } };
    assert.strictEqual(queue.parseRetryAfter(resSec), 3000, 'Retry-After: "3" should be 3000ms');

    const resFloat = { headers: { get: (h) => (h === 'Retry-After' ? '1.5' : null) } };
    assert.strictEqual(queue.parseRetryAfter(resFloat), 1500, 'Retry-After: "1.5" should be 1500ms');

    const targetDate = new Date(Date.now() + 5000).toUTCString();
    const resDate = { headers: { get: (h) => (h === 'Retry-After' ? targetDate : null) } };
    const parsedDate = queue.parseRetryAfter(resDate);
    assert(parsedDate >= 3000 && parsedDate <= 6000, `Parsed date should be ~5000ms from now (got ${parsedDate}ms)`);
    console.log('  ✔ Retry-After header parsed accurately (seconds and HTTP Date)');
  }

  // Test 4: AbortController Wiring
  {
    console.log('\n[Test 4] AbortController wiring and immediate queue clearance');
    const ac = new AbortController();
    const queue = new AsyncRateLimitedQueue({
      signal: ac.signal,
      delays: { default: 50 }
    });

    const papers = [
      { id: 1, title: 'Paper 1' },
      { id: 2, title: 'Paper 2' },
      { id: 3, title: 'Paper 3' },
      { id: 4, title: 'Paper 4' },
      { id: 5, title: 'Paper 5' }
    ];

    let itemsStarted = 0;
    const processPromise = queue.processAll(papers, async (p) => {
      itemsStarted++;
      if (itemsStarted === 2) {
        ac.abort();
      }
      await queue._sleep(100);
      return { valid: true };
    });

    let caughtError = null;
    try {
      await processPromise;
    } catch (e) {
      caughtError = e;
    }

    assert(caughtError !== null, 'Queue should throw on abort');
    assert.strictEqual(caughtError.name, 'AbortError', 'Thrown error must be AbortError');
    assert.strictEqual(queue.pendingQueue.length, 0, 'Pending queue memory must be cleared immediately upon abort');
    assert.strictEqual(queue.total, 0, 'Counters must be reset upon abort');
    console.log('  ✔ AbortSignal immediately aborts queue, rejects pending tasks, and purges memory');
  }

  // Test 5: UI Progress Sync
  {
    console.log('\n[Test 5] UI Progress Sync formatting and live emission');
    const progressEvents = [];
    const queue = new AsyncRateLimitedQueue({
      concurrency: 1,
      delays: { default: 10 },
      onProgress: (evt) => {
        progressEvents.push(evt);
      }
    });

    const papers = [
      { id: 1, title: 'Alpha trial study' },
      { id: 2, title: 'Beta cohort study' },
      { id: 3, title: 'Gamma meta-analysis' }
    ];

    await queue.processAll(papers, async (p, idx) => {
      return { valid: idx !== 1, status: idx !== 1 ? 'Verified ✔' : 'Unresolved' };
    });

    assert.strictEqual(progressEvents.length, 3, 'Should emit progress event for each completed paper');
    assert.strictEqual(progressEvents[0].message, 'Validating reference 1 of 3 (33%)');
    assert.strictEqual(progressEvents[1].message, 'Validating reference 2 of 3 (67%)');
    assert.strictEqual(progressEvents[2].message, 'Validating reference 3 of 3 (100%)');
    assert.strictEqual(progressEvents[2].verifiedCount, 2);

    console.log('  ✔ Progress updates emitted matching format: "Validating reference ${completed} of ${total} (${percent}%)"');
  }

  // Test 6: Dynamic Concurrency Allocation
  {
    console.log('\n[Test 6] Dynamic Concurrency Allocation (Unauthenticated vs Authenticated)');
    // Case A: Unauthenticated
    const qUnauth = new AsyncRateLimitedQueue({ s2ApiKey: null });
    assert.strictEqual(qUnauth.concurrency, 1, 'Unauthenticated queue must force concurrency to 1');
    assert.strictEqual(qUnauth.delays.s2, 1200, 'Unauthenticated queue must enforce delays.s2 = 1200ms');

    // Case B: Explicit concurrency passed without key should still be constrained to 1
    const qUnauthExplicit = new AsyncRateLimitedQueue({ s2ApiKey: '', concurrency: 4 });
    assert.strictEqual(qUnauthExplicit.concurrency, 1, 'Unauthenticated queue must remain concurrency: 1 globally');

    // Case C: Authenticated
    const qAuth = new AsyncRateLimitedQueue({ s2ApiKey: 'valid-api-key', concurrency: 3 });
    assert.strictEqual(qAuth.concurrency, 3, 'Authenticated queue should respect allocated concurrency');
    assert.strictEqual(qAuth.delays.s2, 200, 'Authenticated queue default delay should be 200ms');

    console.log('  ✔ Concurrency dynamically allocated: unauthenticated = 1 worker (1200ms delay), authenticated = 2+ workers (200ms delay)');
  }

  // Test 7: Sequential Backoff Circuit Breaker
  {
    console.log('\n[Test 7] Sequential Backoff Circuit Breaker on 2 Consecutive 429s');
    let s2Calls = 0;
    const mock429Always = async (url) => {
      s2Calls++;
      return {
        ok: false,
        status: 429,
        headers: { get: () => null }
      };
    };

    const queue = new AsyncRateLimitedQueue({
      delays: { s2: 10, default: 10 },
      maxRetries: 0,
      fetchImpl: mock429Always
    });

    assert.strictEqual(queue.isCircuitOpen('s2'), false, 'Circuit breaker should initially be closed');
    assert.strictEqual(queue.formatOnly, false, 'Format-only mode should initially be false');

    // Request 1: 429 returns
    await queue.fetchWithRateLimit('s2', 'https://api.semanticscholar.org/test1');
    assert.strictEqual(queue.consecutive429.s2, 1, 'Consecutive 429 count should be 1');
    assert.strictEqual(queue.isCircuitOpen('s2'), false, 'Circuit breaker should not trip on single 429');

    // Request 2: Consecutive 429 returns
    await queue.fetchWithRateLimit('s2', 'https://api.semanticscholar.org/test2');
    assert.strictEqual(queue.consecutive429.s2, 2, 'Consecutive 429 count should be 2');
    assert.strictEqual(queue.isCircuitOpen('s2'), true, 'Circuit breaker must trip after 2 consecutive 429s');
    assert.strictEqual(queue.fallbackProvider, 'epmc', 'Fallback provider must switch to Europe PMC');
    assert.strictEqual(queue.formatOnly, true, 'Remaining items must be flagged for format-only validation');

    console.log('  ✔ Circuit breaker tripped after 2 consecutive 429s');
    console.log('  ✔ Active provider switched to Europe PMC; remaining items flagged for format-only validation');
  }

  // Test 8: Sub-second Progress Status Granularity
  {
    console.log('\n[Test 8] Sub-second Progress Status Granularity');
    const recordedStatuses = [];
    const queue = new AsyncRateLimitedQueue({
      onProgress: (evt) => {
        if (evt.subStatus || evt.statusMessage) {
          recordedStatuses.push(evt.subStatus || evt.statusMessage);
        }
      }
    });

    queue.reportStatus('Validating with Europe PMC...', { endpoint: 'epmc' });
    queue.reportStatus('Backing off (S2 Rate Limit)...', { endpoint: 's2' });

    assert(recordedStatuses.includes('Validating with Europe PMC...'), 'Must report "Validating with Europe PMC..."');
    assert(recordedStatuses.includes('Backing off (S2 Rate Limit)...'), 'Must report "Backing off (S2 Rate Limit)..."');

    console.log('  ✔ Sub-second statuses correctly reported:');
    console.log('    • "Validating with Europe PMC..."');
    console.log('    • "Backing off (S2 Rate Limit)..."');
  }

  console.log('\n========================================');
  console.log(' ALL 8 QUEUE CONTROLLER TESTS PASSED ✔');
  console.log('========================================');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
