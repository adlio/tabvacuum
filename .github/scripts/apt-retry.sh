#!/usr/bin/env bash
# Runs a command that installs Ubuntu packages, and starts it again if it fails or
# takes too long. The runner's nearest mirror sometimes serves at about 100 kB/s:
# apt never calls that a failure, and one job spent 13 minutes on a 64 MB download.
# A retry keeps what was downloaded and uses Ubuntu's own servers.
set -u
echo 'Acquire::Retries "3"; Acquire::http::Timeout "20"; Acquire::https::Timeout "20";' | sudo tee /etc/apt/apt.conf.d/80-retries >/dev/null
for attempt in 1 2 3; do
  timeout --kill-after=10 "${APT_TIMEOUT:-180}" bash -c "$1" && exit 0
  echo "::warning::Package install attempt $attempt failed or was too slow"
  sudo pkill -x apt-get; sleep 2
  sudo dpkg --configure -a
  if grep -qs 'priority:2' /etc/apt/apt-mirrors.txt; then
    sudo sed -i '/priority:1$/d' /etc/apt/apt-mirrors.txt # the cloud provider's mirror
    cat /etc/apt/apt-mirrors.txt
  fi
done
exit 1
