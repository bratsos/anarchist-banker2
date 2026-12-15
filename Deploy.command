#!/bin/zsh
exec /bin/zsh "${0:A:h}/scripts/launch.zsh" deploy "$@"
