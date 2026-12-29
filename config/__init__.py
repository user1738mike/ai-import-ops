# Config package marker. Importing the Celery app here is the conventional
# Django integration point: every process that loads Django settings also
# knows how to publish tasks.
from .celery import app as celery_app

__all__ = ["celery_app"]
