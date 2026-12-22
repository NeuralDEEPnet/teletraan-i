# Why the test that closes a window can hang on a Mac.
for round in 1 2 3; do
  echo "== round $round"
  (node --test --test-timeout=300000 test/folder.test.ts test/core.test.ts test/workspace.test.ts test/providers.test.ts test/autopilot.test.ts > /dev/null 2>&1) &
  others=$!
  (node --test --test-timeout=70000 test/cli.test.ts | grep -E "✔|✖|expected|actual|Error|still waited|ended early" | head -40) &
  test=$!
  for i in $(seq 1 70); do kill -0 $test 2>/dev/null || break; sleep 0.5; done
  if kill -0 $test 2>/dev/null; then
    echo "== hangs"
    ps -axo pid,ppid,pgid,stat,etime,wchan,command | grep -E "[p]ython|[c]li\.ts" | cut -c1-260
    for pid in $(pgrep -f "import os, pty|--import.*slow.mjs"); do echo "-- $pid"; sample $pid 1 2>/dev/null | sed -n '/Call graph/,/Total number/p' | head -70; lsof -p $pid -a -d 0-40 | cut -c1-160; done
  fi
  wait $test
  kill $others 2>/dev/null; pkill -f "test/folder.test.ts" 2>/dev/null; sleep 2
done
true
