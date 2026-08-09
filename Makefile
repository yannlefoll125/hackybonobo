.PHONY: start stop restart test backend-test extension-test spec-check

start: stop
	docker compose up --build -d

stop:
	docker compose down

restart: stop start

test: backend-test extension-test spec-check

# The contract pack ships a copy of openapi.yaml so it stays self-contained.
# Fail loudly if it drifts from the backend's authoritative copy.
spec-check:
	diff -u backend/openapi.yaml spec/openapi.yaml

backend-test:
	PYTHONPATH=backend python3 -m unittest discover -s backend/tests -v

extension-test:
	node --test extension/tests/*.test.mjs
	node --check extension/service-worker.js
	node --check extension/popup.js
	node --check extension/page-tracker.js
	node --check extension/import.js
