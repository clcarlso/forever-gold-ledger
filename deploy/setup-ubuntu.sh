#!/usr/bin/env bash
# One-time setup for a fresh Ubuntu 24.04 server. Run as root:
#   curl -fsSL https://raw.githubusercontent.com/clcarlso/forever-gold-ledger/main/deploy/setup-ubuntu.sh | bash
# Installs Docker, adds 2 GB of swap (the image build needs it on small servers), turns on the
# firewall (SSH only: the bot needs no open ports), turns on automatic security updates, and
# clones the repo into /opt/forever-gold-ledger. Safe to run again.
set -euo pipefail

DIR=/opt/forever-gold-ledger
REPO=https://github.com/clcarlso/forever-gold-ledger.git

apt-get update -y
apt-get install -y ca-certificates curl git ufw unattended-upgrades

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker

if ! swapon --show | grep -q /swapfile; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

ufw allow OpenSSH
ufw --force enable

dpkg-reconfigure -f noninteractive unattended-upgrades

if [ ! -d "$DIR/.git" ]; then
  git clone "$REPO" "$DIR"
fi

echo
echo "Done. Next, from your PC (PowerShell, in the repo folder):"
echo "  scp .env root@<server ip>:$DIR/.env"
echo "Then on the server:"
echo "  cd $DIR && docker compose up -d --build"
