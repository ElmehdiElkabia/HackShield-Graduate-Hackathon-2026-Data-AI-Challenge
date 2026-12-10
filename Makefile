# VeriClaim: one entry point to install, develop, test, evaluate and demonstrate the application.
# Run `make` for the command list. Every target runs from the repository root and reads the root
# .env (created by `make setup`). The logic lives in scripts/ops/*.sh; this file only routes.
#
# Variables: SERVICE=web (logs), TAIL=100 (logs), PHOTO=car.jpg (vision-check),
# DATASET=official-synthetic (eval), BACKUP=backups/<dir> and CONFIRM=yes (restore),
# BACKUP_DIR=/path (backup), DRY_RUN=1 (clean).

SHELL := bash
.SHELLFLAGS := -eu -o pipefail -c
.DEFAULT_GOAL := help
MAKEFLAGS += --no-print-directory

OPS := scripts/ops
WEB := apps/web
COMPOSE := docker compose --profile live

##@ Setup

.PHONY: help
help: ## Show this list
	@colour=0; if [ -t 1 ] && [ -z "$${NO_COLOR-}" ]; then colour=1; fi; \
	awk -v colour="$$colour" 'BEGIN { FS = ":.*## "; if (colour) { b = "\033[1m"; c = "\033[36m"; n = "\033[0m" } } \
	  /^##@/ { printf "\n%s%s%s\n", b, substr($$0, 5), n; next } \
	  /^[a-z][a-z0-9-]*:.*## / { printf "  %s%-14s%s %s\n", c, $$1, n, $$2 }' $(MAKEFILE_LIST)
	@printf '\nFirst run: make setup, make model, make up (or make mock). Docs: README.md, docs/DEPLOYMENT.md\n'

.PHONY: setup
setup: ## Check prerequisites, create or complete the root .env (secrets kept), prepare folders
	@bash $(OPS)/setup.sh setup

.PHONY: install install-web install-agents
install: install-web install-agents ## Install host-side dependencies (only for make dev, check, test)
install-web: ## npm ci and prisma generate in apps/web
	@bash $(OPS)/setup.sh install-web
install-agents: ## Python virtual environment for apps/agents
	@bash $(OPS)/setup.sh install-agents

.PHONY: model
model: ## Download and verify the Qwen3-VL vision model (about 1.6 GB, resumable)
	@bash apps/agents/scripts/get_model.sh
	@source $(OPS)/lib.sh && { model_permissions || warn "The vision container (user 10002) cannot read $$(model_dir): chmod a+rx the folder and a+r the .gguf files"; }

##@ Development (host processes with hot reload)

.PHONY: dev web agents
dev: ## PostgreSQL in Docker, migrations, then FastAPI (live) and Next.js on the host
	@bash $(OPS)/dev.sh dev
web: ## Next.js only (expects PostgreSQL, see make dev)
	@bash $(OPS)/dev.sh web
agents: ## FastAPI agents only, on AI_ENGINE_URL's port
	@bash $(OPS)/dev.sh agents

##@ Docker

.PHONY: build up mock down restart logs status health samples
build: ## Build the web, release and agents images
	@$(COMPOSE) build
up: ## Start everything in live mode: PostgreSQL, migrations, FastAPI, vision model, web
	@bash $(OPS)/stack.sh up
mock: ## Start without AI services: web with the labelled mock engine
	@bash $(OPS)/stack.sh mock
down: ## Stop and remove the containers; volumes (data) are kept
	@bash $(OPS)/stack.sh down
restart: ## make down, then make up
	@$(MAKE) down
	@$(MAKE) up
logs: ## Follow logs (SERVICE=web, TAIL=100)
	@$(COMPOSE) logs --follow --tail=$(or $(TAIL),100) $(SERVICE)
status: ## Containers and their health
	@$(COMPOSE) ps --all --format 'table {{.Service}}\t{{.State}}\t{{.Status}}'
health: ## End-to-end readiness: web, storage, web -> FastAPI -> vision, and the actual mode
	@bash $(OPS)/stack.sh health
samples: ## Load the four official dossiers into the running app (idempotent)
	@bash $(OPS)/stack.sh samples

##@ Database (in the Compose project)

.PHONY: migrate seed db-status
migrate: ## Apply pending Prisma migrations (never resets)
	@$(COMPOSE) run --rm migrations ./node_modules/.bin/prisma migrate deploy
seed: ## Migrations, then the idempotent seeders: policies, administrator, demo claim
	@$(COMPOSE) run --rm migrations
db-status: ## Prisma migration status
	@$(COMPOSE) run --rm migrations ./node_modules/.bin/prisma migrate status

##@ Quality

.PHONY: lint typecheck validate test test-web test-agents test-e2e check web-build
lint: ## ESLint (apps/web)
	@cd $(WEB) && npm run lint
typecheck: ## Next.js route types and TypeScript
	@cd $(WEB) && ./node_modules/.bin/next typegen && ./node_modules/.bin/tsc --noEmit
validate: ## Prisma schema, Compose file and shell scripts
	@cd $(WEB) && ./node_modules/.bin/prisma validate
	@$(COMPOSE) config --quiet && echo "docker-compose.yml is valid"
	@for script in $(OPS)/*.sh apps/agents/scripts/*.sh; do bash -n "$$script"; done && echo "Shell scripts parse"
test-web: ## Web unit tests (no database)
	@cd $(WEB) && npm test
test-agents: ## Python tests of the engine (no root .env, no network)
	@source $(OPS)/lib.sh && agents_python -m pytest -p no:cacheprovider -o addopts= -q
test-e2e: ## HTTP and database suites on a disposable database and a mock-mode production build
	@bash $(OPS)/isolated-tests.sh
test: test-web test-agents test-e2e ## All regression suites (mock engine for the application)
web-build: ## Production build of apps/web
	@cd $(WEB) && npm run build
check: validate lint typecheck test-web test-agents web-build ## Everything CI checks except the HTTP suites

##@ Evaluation (real engine, results never overwritten)

.PHONY: eval stress vision-check
eval: ## New live benchmark of the official dataset through the app (DATASET=...)
	@bash $(OPS)/stack.sh eval
stress: ## The engine's robustness runner: 65 perturbations and 300 seeded combinations
	@source $(OPS)/lib.sh && agents_python -m eval.perturbations
vision-check: ## Vision model health; with PHOTO=car.jpg, one timed real inference
	@bash $(OPS)/stack.sh vision-check

##@ Maintenance

.PHONY: backup restore clean
backup: ## Database and evidence archive in backups/ (web pauses a few seconds)
	@bash $(OPS)/maintenance.sh backup
restore: ## Restore BACKUP=<dir> into a new separate project, after confirmation
	@bash $(OPS)/maintenance.sh restore
clean: ## Remove build caches only (DRY_RUN=1 to preview); never data or volumes
	@bash $(OPS)/maintenance.sh clean

##@ Demonstration

.PHONY: demo
demo: ## Check configuration, model, kit files, services, data and engine; start live; print URL
	@bash $(OPS)/stack.sh demo
