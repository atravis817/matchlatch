#!/usr/bin/env bash
set -euo pipefail

echo "=== 1. 12-Route API ESM Import Check ==="
for f in api/*.mjs; do
  node --input-type=module -e "import('./$f').then(() => console.log('OK', '$f')).catch(e => { console.error('FAIL', '$f', e.message); process.exit(1); })"
done

echo "=== 2. Static Audit ==="
node scripts/audit.mjs

echo "=== 3. Commerce Policy Check ==="
node scripts/check-commerce-policy.mjs

echo "ALL CHECKS PASSED"
