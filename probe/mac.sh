# Why the test that closes a window can hang on a Mac.
which -a python3 node; python3 --version
for load in 0 8; do
  for i in $(seq 1 $load); do (while :; do :; done) & done
  for round in 1 2 3 4 5; do
    (node --test --test-timeout=25000 --test-name-pattern="window is closed" test/cli.test.ts | grep -E "✔|✖|expected|actual|Error" | head -5) &
    test=$!
    for i in $(seq 1 24); do kill -0 $test 2>/dev/null || break; sleep 0.5; done
    if kill -0 $test 2>/dev/null; then
      echo "== hangs, load $load, round $round"
      ps -axo pid,ppid,pgid,stat,etime,wchan,command | grep -E "[p]ython|[c]li\.ts" | cut -c1-220
      for pid in $(pgrep -f "src/cli.ts|import os, pty"); do echo "-- $pid"; sample $pid 1 2>/dev/null | sed -n '/Call graph/,/Total number/p' | head -60; lsof -p $pid -a -d 0-30 | cut -c1-160; done
      pkill -KILL -f "src/cli.ts"
    fi
    wait $test
  done
  kill $(jobs -p) 2>/dev/null
done
true
