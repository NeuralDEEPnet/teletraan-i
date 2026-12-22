#!/bin/bash
# Prints pictures into the log, because that is the one place that they can be read from.
for file in "$@"; do
  name=$(basename "$file" .jpg)
  base64 < "$file" | tr -d '\r\n' | fold -w 900 | sed "s/^/PIC $name /"; echo
done
