#!/usr/bin/env bash
exec perl "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/nc-lint.pl" --only vocabulary --no-color "$@"
