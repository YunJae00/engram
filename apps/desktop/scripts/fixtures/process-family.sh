#!/bin/sh
role="${1:-command}"
here=$(pwd)
echo "$$" >> "$here/family.list"
case "$role" in
  command)
    sh "$0" child &
    sh "$0" parent &
    ;;
  parent)
    sh "$0" orphan &
    exit 0
    ;;
esac
beat=0
while [ "$beat" -lt 600 ]; do
  echo "$beat" >> "$here/$role.beat"
  beat=$((beat + 1))
  sleep 0.1
done
