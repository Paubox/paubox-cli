#!/bin/sh
set -eu

TOKEN='route-check-not-a-real-key'

lines=$(mktemp)
body=$(mktemp)
fails=$(mktemp)
trap 'rm -f "$lines" "$body" "$fails"' EXIT

grep -E '^[A-Z]+ https://' | sort -u > "$lines" || true

if [ ! -s "$lines" ]; then
  echo "route-check: no requests given" >&2
  exit 1
fi

while read -r method url; do
  case "$method" in
    POST|PUT|PATCH) set -- -H 'Content-Type: application/json' --data '{}' ;;
    *) set -- ;;
  esac
  status=$(curl -sS -m 20 -o "$body" -w '%{http_code}' -X "$method" \
    -H "Authorization: Token token=$TOKEN" "$@" "$url" || echo 000)
  if { [ "$status" = 401 ] || [ "$status" = 403 ]; } &&
     jq -e '(.name | type == "string") or (.errors | type == "array" and length > 0)' "$body" > /dev/null 2>&1; then
    echo "ok   $status $method $url"
  else
    echo "FAIL $status $method $url  <- expected a JSON 401 or 403 for a bad key; an empty or HTML 404 means the path is not routed"
    echo "$method $url" >> "$fails"
  fi
done < "$lines"

if [ -s "$fails" ]; then
  echo "See https://docs.paubox.com for the documented paths." >&2
  exit 1
fi
