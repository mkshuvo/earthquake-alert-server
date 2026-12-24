#!/usr/bin/env node
/**
 * Generates a STABLE VAPID keypair for web-push and appends it to .env.
 *
 * - Idempotent: if both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY already
 *   exist in .env, exits without touching anything.
 * - Runs under umask 077 and chmods .env to 0600 so key material is
 *   never world-readable.
 * - NEVER prints private (or public) key material to stdout.
 *
 * Usage: node scripts/generate-vapid-keys.js [target-env-file]  (cwd = repo root)
 *        Defaults to .env — pass an explicit gitignored file (e.g. .env.prod)
 *        when the repo's .env is git-tracked, so key material never lands in
 *        a tracked file.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const webpush = require('web-push');

const envPath = path.resolve(process.cwd(), process.argv[2] || '.env');

// Restrictive umask for anything this script creates or modifies.
process.umask(0o077);

function readEnv() {
  try {
    return fs.readFileSync(envPath, 'utf8');
  } catch {
    return '';
  }
}

function hasKey(content, name) {
  return new RegExp(`^${name}=\\S`, 'm').test(content);
}

const content = readEnv();
if (hasKey(content, 'VAPID_PUBLIC_KEY') && hasKey(content, 'VAPID_PRIVATE_KEY')) {
  console.log('VAPID keys already present in .env — nothing to do.');
  process.exit(0);
}

const { publicKey, privateKey } = webpush.generateVAPIDKeys();

const prefix = content.length > 0 && !content.endsWith('\n') ? '\n' : '';
const stamp = new Date().toISOString();
const pubLine = 'VAPID_PUBLIC_KEY=' + publicKey + '\n';
const privLine = 'VAPID_PRIVATE_KEY=' + privateKey + '\n';
const block =
  prefix +
  '# Web-push VAPID keypair (generated ' + stamp + ')\n' +
  pubLine +
  privLine;

fs.appendFileSync(envPath, block, { mode: 0o600 });
try {
  fs.chmodSync(envPath, 0o600);
} catch {
  // Best effort; umask already covers created files.
}

console.log('Generated VAPID keypair and appended to .env (mode 0600).');