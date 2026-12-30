# Local development with Docker Compose

Run InvoiceFlow without installing Node.js or MongoDB on your computer. This setup is for local development and synthetic data only, not a production deployment.

## Start

From the repository root, with a current Docker Desktop or Docker Engine (28.0 or newer) and the Docker Compose plugin:

```sh
docker compose up --build
```

Once Vite starts, open [http://127.0.0.1:5173](http://127.0.0.1:5173). Allow a little time for the first dependency install and health checks. You can register a local freelancer account without loading demo data.

The frontend proxies `/api` to Express over a private Compose network. MongoDB has no published host port and uses the fixed `invoiceflow_dev` database on a Compose-managed volume. Do not expose these services to the internet, change the loopback binding, or connect the stack to a production database. This setup does not load your host's application `.env` files or enable external payment or email services.

## Optional demo records

With the stack running, use a second terminal from the repository root:

```sh
docker compose exec backend npm run seed
```

This explicitly adds synthetic records and local demo accounts to the Compose database and prints the demo sign-ins. Start-up never seeds or deletes records. Only use these sign-ins on your loopback development instance.

## Edit and stop

Source files are mounted read-only in the containers; edit them in your normal checkout. Vite and Node watch source changes. If your Docker host doesn't propagate a file change, restart the affected service. Re-run `docker compose up --build` after changing dependencies, Vite configuration, or a build file. Each backend container start generates a fresh session signing key, so you may need to log in again after a restart.

```sh
docker compose ps
docker compose logs backend
docker compose down
```

The last command stops and removes containers but keeps the named database volume. If port 5173 is busy, stop the other development server before starting this stack. For running automated tests, follow [the contributor guide](../CONTRIBUTING.md#test-your-change) and use a separate disposable test database, not this development volume.
