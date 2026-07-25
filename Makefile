.PHONY: start test backend-test extension-test

start:
	docker compose down
	docker compose up --build

test: backend-test extension-test

backend-test:
	PYTHONPATH=backend python3 -m unittest discover -s backend/tests -v

extension-test:
	node --test extension/tests/*.test.mjs
	node --check extension/service-worker.js
	node --check extension/popup.js
	node --check extension/page-tracker.js
	node --check extension/import.js
