.PHONY: install run migrate makemigrations test lint format shell docker-up docker-down docker-logs validate-extraction

install:
	python -m pip install -r requirements/dev.txt

run:
	python manage.py runserver

migrate:
	python manage.py migrate

makemigrations:
	python manage.py makemigrations

test:
	pytest

lint:
	ruff check apps config tests

format:
	black apps config tests
	ruff check --fix apps config tests

shell:
	python manage.py shell

docker-up:
	docker compose up --build

docker-down:
	docker compose down

docker-logs:
	docker compose logs -f

validate-extraction:
	python manage.py validate_extraction --dir "$(DIR)"
