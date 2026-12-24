#!/usr/bin/env node
// Self-runnable tests for the test-drive skill's scripts and the eval fixture.
// Usage: node evals/test_scripts.mjs   (exit 0 = pass; needs Node 22+)
// No network, no model, no real register: everything runs in temporary folders.
// The browser test starts a headless Chrome or Brave with a throwaway profile, and is
// skipped, saying so, when neither is installed.
import "./tests/scripts.test.mjs"
import "./tests/evals.test.mjs"
import "./tests/browser.test.mjs"
