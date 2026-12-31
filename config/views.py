"""Serve the built React frontend from Django when a build is present.

Production deployments that run `npm run build` followed by `collectstatic`
get the SPA at `/` from `STATIC_ROOT` (the same hashed assets the served HTML
references). Without a frontend build, `/` keeps its historical behaviour and
redirects to the template shipment list.
"""

from __future__ import annotations

from pathlib import Path

from django.conf import settings
from django.http import FileResponse, Http404
from django.shortcuts import redirect
from django.urls import reverse


def _frontend_index_path() -> Path | None:
    candidates = (
        Path(settings.STATIC_ROOT) / "index.html",
        Path(settings.BASE_DIR) / "frontend" / "dist" / "index.html",
    )
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


def frontend_index(request):
    index_path = _frontend_index_path()
    if index_path is None:
        return redirect(reverse("ui:shipment_list"))
    return FileResponse(index_path.open("rb"), content_type="text/html")


def frontend_spa_fallback(request):
    index_path = _frontend_index_path()
    if index_path is None:
        raise Http404("Frontend build not found.")
    return FileResponse(index_path.open("rb"), content_type="text/html")


def frontend_asset(request, asset_path: str):
    roots = (
        Path(settings.STATIC_ROOT),
        Path(settings.BASE_DIR) / "frontend" / "dist",
    )
    for root in roots:
        root_resolved = root.resolve()
        candidate = (root_resolved / "assets" / asset_path).resolve()
        if candidate.is_relative_to(root_resolved) and candidate.is_file():
            return FileResponse(candidate.open("rb"))
    raise Http404("Frontend asset not found.")
