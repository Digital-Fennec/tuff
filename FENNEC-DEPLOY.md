# Digital Fennec deploy notes (branch fennec-deploy, base: upstream tag v1.10.0)
- Host: dazzling-grove, /home/ploi/containers/tuff, domain tasks.fennec.digital (Cloudflare Access in front).
- Only change vs upstream: docker-compose.fennec.yml and this file. Images are the upstream release image ghcr.io/usetuff/tuff:<TUFF_VERSION>.
- Update: git fetch --tags, merge the new tag, set TUFF_VERSION in the env file, docker compose up -d. Take a manual DB dump first.
- UPDATE_CHECK=off (no call to api.github.com). GitHub Actions are disabled on this fork.
