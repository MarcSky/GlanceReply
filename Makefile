.PHONY: g2

PORT ?= 5173

# The backend address is private, so it lives in the root .env (ignored by git), which Vite reads:
#   VITE_API_URL=https://your-backend
#   VITE_BOT_NAME=@YourBot
g2: ## Glasses dev server and the Even Hub simulator, stopped together with Ctrl+C
	@grep -q '^VITE_API_URL=' .env 2>/dev/null || { echo 'Add VITE_API_URL and VITE_BOT_NAME to .env'; exit 1; }
	@! lsof -nP -iTCP:$(PORT) -sTCP:LISTEN >/dev/null || { echo "Port $(PORT) is busy: stop that server or run make g2 PORT=5174"; exit 1; }
	@trap 'kill 0' EXIT; \
	pnpm dev:glasses --port $(PORT) --strictPort & \
	until curl -sf -o /dev/null http://localhost:$(PORT); do sleep 0.5; done; \
	evenhub-simulator --automation-port 9898 http://localhost:$(PORT)
