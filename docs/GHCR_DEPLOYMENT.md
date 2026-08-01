# GitHub Container Registry Deployment

DrawDB Docker images are built and published to GitHub Container Registry (GHCR) from **version tags** (`v*`) — not from branch pushes. Pushing a tag runs the e2e suite first, and the image is published only if it passes.

## Available Images

Images are available at: `ghcr.io/anatoly-lab/drawdb-mcp`

## Tags

Publishing is driven by git tags, so every image corresponds to a released version. There is no `main` or `develop` image.

A **stable** tag such as `v2.1.0` publishes:

- `latest` - the most recent stable release
- `2` - the latest 2.x release
- `2.1` - the latest 2.1.x release
- `2.1.0` - that exact release

A **prerelease** tag such as `v2.0.0-beta.1` publishes only its exact version:

- `2.0.0-beta.1`

A prerelease deliberately moves neither `latest` nor the `2` / `2.0` rollups, so `:latest` never resolves to a beta and an existing deployment pinned to a major or minor line is never upgraded onto one. Pin the full version to run a prerelease.

Note the image tags carry no `v` prefix even though the git tags do (`v2.1.0` publishes `2.1.0`).

## Pull and Run

### Quick Start (One Command)

```bash
docker run \
  --name drawdb \
  -p 8080:80 \
  -p 3000:3000 \
  --restart unless-stopped \
  ghcr.io/anatoly-lab/drawdb-mcp:latest
```

Then access:

- **GUI**: http://localhost:8080
- **MCP Server**: http://localhost:3000 (for AI assistants)

### Using docker-compose (recommended for production)

```yaml
version: "3.8"

services:
  drawdb:
    image: ghcr.io/anatoly-lab/drawdb-mcp:latest
    container_name: drawdb
    ports:
      - "8080:80" # GUI and WebSocket (proxied through nginx)
      - "3000:3000" # Direct MCP server access for Claude Desktop/LLM clients
    environment:
      - NODE_ENV=production
    restart: unless-stopped
```

Save as `docker-compose.yml` and run:

```bash
docker-compose up -d
```

## Authentication

Images are public by default. If you need to authenticate:

```bash
echo $GITHUB_TOKEN | docker login ghcr.io -u USERNAME --password-stdin
```

## Build Workflow

Images are built using GitHub Actions on:

- Push to `main` or `develop` branches
- Creation of version tags (e.g., `v1.0.0`)
- Pull requests to `main` (build only, no push)

See `.github/workflows/docker-publish.yml` for the complete workflow.

## Image Contents

Each image contains:

- **Frontend**: React application served by nginx on port 80
- **Backend**: NestJS MCP server on port 3000
- **WebSocket**: Remote control for AI assistants (proxied through nginx at `/remote-control`)

The image uses Alpine Linux for minimal size and runs as a non-root user for security.

## Making Images Public

After the first push, the package will be private by default. To make it public:

1. Go to https://github.com/anatoly-lab/drawdb-mcp/packages
2. Click on the package
3. Click "Package settings"
4. Scroll to "Danger Zone"
5. Click "Change visibility" → "Public"

## Advanced Usage

### Kubernetes

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: drawdb
spec:
  replicas: 1
  selector:
    matchLabels:
      app: drawdb
  template:
    metadata:
      labels:
        app: drawdb
    spec:
      containers:
        - name: drawdb
          image: ghcr.io/anatoly-lab/drawdb-mcp:latest
          ports:
            - containerPort: 80
              name: http
            - containerPort: 3000
              name: mcp
          env:
            - name: NODE_ENV
              value: "production"
```

### Environment Variables

The following environment variables can be configured:

- `NODE_ENV` - Set to `production` for production deployments
- `VITE_REMOTE_CONTROL_ENABLED` - Already set to `true` in the image
- `VITE_REMOTE_CONTROL_WS` - Override WebSocket URL (auto-detected by default)

## Troubleshooting

### Cannot pull image

- Ensure the package is set to public
- If private, authenticate with `docker login ghcr.io`

### WebSocket not connecting

- Check that port 80 or your mapped port is accessible
- WebSocket URL is auto-detected from browser location

### MCP server not accessible

- Ensure port 3000 is exposed and mapped correctly
- For Claude Desktop, use `http://localhost:3000` as the MCP endpoint
