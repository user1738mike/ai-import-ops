"""Shared shipment alert data for authenticated Django pages."""

from apps.shipments.views_ui import shipment_dashboard_data


def shipment_dashboard_context(request):
    if not request.user.is_authenticated:
        return {}
    dashboard = getattr(request, "shipment_dashboard", None)
    if dashboard is None:
        dashboard = shipment_dashboard_data(request)
        request.shipment_dashboard = dashboard
    return {
        "exception_count": dashboard["exception_count"],
        "query": dashboard["query"],
        "period": dashboard["period"],
        "mode": dashboard["mode"],
        "stage": dashboard["stage"],
        "triage": dashboard["triage"],
    }
