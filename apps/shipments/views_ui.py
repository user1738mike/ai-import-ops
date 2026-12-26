"""Authenticated server-rendered shipment and onboarding pages."""

import csv
from datetime import timedelta

from django.contrib import messages
from django.contrib.auth.mixins import LoginRequiredMixin
from django.db.models import Prefetch
from django.http import HttpResponse
from django.shortcuts import get_object_or_404, redirect, render
from django.urls import reverse
from django.utils import timezone
from django.views.generic import CreateView, DetailView, ListView, View

from apps.accounts.models import UserProfile
from apps.accounts.services import active_workspace_for_request
from apps.documents.extractors.errors import ExtractionError
from apps.documents.models import (
    DOCUMENT_TYPE_CHOICES,
    EXTRACTABLE_DOCUMENT_TYPE_CHOICES,
    Document,
    ExtractionRun,
)
from apps.documents.services.upload import save_uploaded_document
from apps.shipments.access import shipments_for_request
from apps.shipments.forms import DocumentUploadForm, ShipmentCreateForm
from apps.shipments.models import CheckRun, ClearanceStage, Shipment, ShipmentTransportMode
from apps.shipments.services.orchestration import run_check_for_shipment

PAGE_SIZE_OPTIONS = (5, 10, 25, 50)
TRIAGE_FILTERS = {"all", "missing", "mismatches", "demurrage", "ready", "exceptions"}


def shipment_dashboard_data(request):
    """Build dashboard metrics and filtered rows from tenant-scoped records."""
    shipments = list(
        shipments_for_request(request)
        .exclude(clearance_stage=ClearanceStage.GATE_OUT)
        .select_related("importer_client")
        .prefetch_related(
            Prefetch(
                "documents",
                queryset=Document.objects.only(
                    "id",
                    "shipment_id",
                    "document_type",
                ).prefetch_related(
                    Prefetch(
                        "extraction_runs",
                        queryset=ExtractionRun.objects.order_by("-created_at", "-pk"),
                        to_attr="ordered_extraction_runs",
                    )
                ),
                to_attr="dashboard_documents",
            ),
            Prefetch(
                "check_runs",
                queryset=CheckRun.objects.order_by("-checked_at", "-pk"),
                to_attr="ordered_check_runs",
            ),
        )
    )
    today = timezone.localdate()
    required_documents = {document_type for document_type, _ in EXTRACTABLE_DOCUMENT_TYPE_CHOICES}
    for shipment in shipments:
        check_run = shipment.ordered_check_runs[0] if shipment.ordered_check_runs else None
        result = check_run.result if check_run is not None else {}
        uploaded_types = {document.document_type for document in shipment.dashboard_documents}
        extracted_search_values = []
        for document in shipment.dashboard_documents:
            runs = document.ordered_extraction_runs
            if runs:
                extracted_fields = runs[0].fields
                for field_name in ("invoice_number", "container_number"):
                    field = extracted_fields.get(field_name)
                    value = field.get("value") if isinstance(field, dict) else field
                    if value:
                        extracted_search_values.append(str(value))
        shipment.extracted_search_values = extracted_search_values
        missing_types = required_documents - uploaded_types
        missing_types.update(result.get("missing_documents") or [])
        failures = result.get("failures") or []
        shipment.latest_check = check_run
        shipment.missing_documents = sorted(missing_types)
        shipment.has_missing_paperwork = bool(missing_types)
        shipment.mismatch_count = sum(
            1 for failure in failures if failure.get("code") == "mismatch"
        )
        shipment.has_mismatch = shipment.mismatch_count > 0
        shipment.unextractable_count = len(result.get("unextractable_documents") or [])
        shipment.has_exceptions = (
            shipment.has_missing_paperwork
            or shipment.has_mismatch
            or shipment.unextractable_count > 0
            or (check_run is not None and not check_run.passed)
        )
        shipment.is_ready_to_lodge = (
            check_run is not None and check_run.passed and not shipment.has_exceptions
        )
        shipment.latest_status = (
            "Missing paperwork"
            if shipment.has_missing_paperwork
            else (
                "Mismatch"
                if shipment.has_mismatch
                else (
                    "Review required"
                    if check_run is not None and not check_run.passed
                    else "Verified" if shipment.is_ready_to_lodge else "Not checked"
                )
            )
        )

        shipment.free_days_remaining = None
        shipment.days_overdue = 0
        shipment.demurrage_start_date = None
        shipment.is_demurrage_risk = False
        if shipment.ata_date is not None and shipment.free_days_allowed is not None:
            shipment.demurrage_start_date = shipment.ata_date + timedelta(
                days=shipment.free_days_allowed
            )
            days_until_demurrage = (shipment.demurrage_start_date - today).days
            shipment.free_days_remaining = max(days_until_demurrage, 0)
            shipment.days_overdue = max(-days_until_demurrage, 0)
            shipment.is_demurrage_risk = days_until_demurrage <= 2

    summary = {
        "active": len(shipments),
        "missing": sum(shipment.has_missing_paperwork for shipment in shipments),
        "mismatches": sum(shipment.has_mismatch for shipment in shipments),
        "demurrage": sum(shipment.is_demurrage_risk for shipment in shipments),
        "exceptions": sum(shipment.has_exceptions for shipment in shipments),
        "ready": sum(shipment.is_ready_to_lodge for shipment in shipments),
    }

    query = request.GET.get("q", "").strip()
    period = request.GET.get("period", "all")
    if period not in {"all", "week", "month"}:
        period = "all"
    mode = request.GET.get("mode", "")
    if mode not in dict(ShipmentTransportMode.choices):
        mode = ""
    stage = request.GET.get("stage", "")
    if stage not in dict(ClearanceStage.choices):
        stage = ""
    triage = request.GET.get("triage", "all")
    if triage not in TRIAGE_FILTERS:
        triage = "all"

    filtered = shipments
    if period == "week":
        week_start = today - timedelta(days=today.weekday())
        filtered = [
            shipment
            for shipment in filtered
            if timezone.localtime(shipment.created_at).date() >= week_start
        ]
    elif period == "month":
        month_start = today.replace(day=1)
        filtered = [
            shipment
            for shipment in filtered
            if timezone.localtime(shipment.created_at).date() >= month_start
        ]
    if mode:
        filtered = [shipment for shipment in filtered if shipment.transport_mode == mode]
    if stage:
        filtered = [shipment for shipment in filtered if shipment.clearance_stage == stage]
    if query:
        normalized_query = query.casefold()
        filtered = [
            shipment
            for shipment in filtered
            if normalized_query
            in " ".join(
                (
                    shipment.reference,
                    shipment.importer_name,
                    shipment.bill_or_awb_number,
                    shipment.port_of_loading,
                    shipment.port_of_discharge,
                    shipment.importer_client.name if shipment.importer_client else "",
                    *shipment.extracted_search_values,
                )
            ).casefold()
        ]
    triage_predicates = {
        "missing": lambda shipment: shipment.has_missing_paperwork,
        "mismatches": lambda shipment: shipment.has_mismatch,
        "demurrage": lambda shipment: shipment.is_demurrage_risk,
        "ready": lambda shipment: shipment.is_ready_to_lodge,
        "exceptions": lambda shipment: shipment.has_exceptions,
    }
    if triage in triage_predicates:
        predicate = triage_predicates[triage]
        filtered = [shipment for shipment in filtered if predicate(shipment)]

    dashboard = {
        "shipments": filtered,
        "summary": summary,
        "exception_count": summary["exceptions"],
        "query": query,
        "period": period,
        "mode": mode,
        "stage": stage,
        "triage": triage,
    }
    request.shipment_dashboard = dashboard
    return dashboard


def _csv_safe(value):
    if isinstance(value, str) and value.startswith(("=", "+", "-", "@", "\t", "\r")):
        return f"'{value}"
    return value


class ShipmentListView(LoginRequiredMixin, ListView):
    """Show a real, tenant-scoped operational dashboard."""

    model = Shipment
    template_name = "shipments/list.html"
    context_object_name = "shipments"

    def get_queryset(self):
        self.dashboard = shipment_dashboard_data(self.request)
        return self.dashboard["shipments"]

    def get_paginate_by(self, queryset):
        try:
            requested_size = int(self.request.GET.get("page_size", "10"))
        except (TypeError, ValueError):
            requested_size = 10
        return requested_size if requested_size in PAGE_SIZE_OPTIONS else 10

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        page_obj = context.get("page_obj")
        context["shipments"] = page_obj.object_list if page_obj else self.object_list
        context.update({key: value for key, value in self.dashboard.items() if key != "shipments"})
        context["page_size"] = self.get_paginate_by(self.object_list)
        context["page_size_options"] = PAGE_SIZE_OPTIONS
        context["filter_query"] = self.request.GET.copy()
        context["filter_query"].pop("page", None)
        context["filter_query"] = context["filter_query"].urlencode()
        context["showing_start"] = page_obj.start_index() if page_obj else 0
        context["showing_end"] = page_obj.end_index() if page_obj else 0
        context["stage_choices"] = ClearanceStage.choices
        context["mode_choices"] = ShipmentTransportMode.choices
        return context


class ShipmentExportView(LoginRequiredMixin, View):
    """Export the same filtered, workspace-scoped shipment rows shown in the table."""

    def get(self, request, *args, **kwargs):
        dashboard = shipment_dashboard_data(request)
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = 'attachment; filename="metis-shipments.csv"'
        writer = csv.writer(response)
        writer.writerow(
            (
                "Shipment ID",
                "Importer / Client",
                "B/L or AWB",
                "Transport Mode",
                "POL",
                "POD",
                "Clearance Stage",
                "ATA",
                "Free Days Remaining",
                "Days Overdue",
                "Latest Check",
            )
        )
        for shipment in dashboard["shipments"]:
            writer.writerow(
                tuple(
                    _csv_safe(value)
                    for value in (
                        shipment.reference,
                        (
                            shipment.importer_client.name
                            if shipment.importer_client
                            else shipment.importer_name
                        ),
                        shipment.bill_or_awb_number,
                        shipment.get_transport_mode_display() or "—",
                        shipment.port_of_loading,
                        shipment.port_of_discharge,
                        shipment.get_clearance_stage_display(),
                        shipment.ata_date.isoformat() if shipment.ata_date else "",
                        (
                            shipment.free_days_remaining
                            if shipment.free_days_remaining is not None
                            else ""
                        ),
                        shipment.days_overdue,
                        shipment.latest_status,
                    )
                )
            )
        return response


class ShipmentDetailView(LoginRequiredMixin, DetailView):
    """Show a user's shipment and source-grounded evidence from its latest check."""

    model = Shipment
    template_name = "shipments/detail.html"
    context_object_name = "shipment"

    def get_queryset(self):
        return shipments_for_request(self.request).prefetch_related(
            "documents__extraction_runs",
            Prefetch(
                "check_runs",
                queryset=CheckRun.objects.order_by("-checked_at", "-pk"),
                to_attr="ordered_check_runs",
            ),
        )

    def get_context_data(self, **kwargs):
        context = super().get_context_data(**kwargs)
        check_runs = self.object.ordered_check_runs
        check_run = check_runs[0] if check_runs else None
        documents = list(self.object.documents.all())
        for document in documents:
            extraction = document.extraction_runs.first()
            document.latest_extraction = extraction
            document.extracted_field_count = (
                sum(
                    1
                    for field in extraction.fields.values()
                    if isinstance(field, dict)
                    and field.get("value") is not None
                    and str(field.get("value")).strip()
                )
                if extraction is not None
                else 0
            )
        context["documents"] = documents
        context["check_run"] = check_run
        context["field_evidence"] = self._field_evidence(check_run) if check_run is not None else []
        result = check_run.result if check_run is not None else {}
        labels = dict(DOCUMENT_TYPE_CHOICES)
        context["missing_documents"] = [
            (document_type, labels.get(document_type, document_type))
            for document_type in result.get("missing_documents", [])
        ]
        return context

    @staticmethod
    def _field_evidence(check_run: CheckRun) -> list[dict]:
        """Pair checked values with provenance from the exact extraction snapshot."""
        evidence_by_document = check_run.extracted_values
        rows = []
        for field_result in check_run.result.get("field_results", []):
            field_name = field_result["field_name"]
            sources = []
            for document_type, value in field_result.get("values", {}).items():
                document_fields = evidence_by_document.get(document_type, {})
                field = document_fields.get(field_name, {})
                confidence = field.get("confidence")
                if isinstance(confidence, bool) or not isinstance(confidence, int | float):
                    confidence = None
                    confidence_class = "confidence-unknown"
                elif confidence > 0.8:
                    confidence_class = "confidence-high"
                elif confidence >= 0.5:
                    confidence_class = "confidence-medium"
                else:
                    confidence_class = "confidence-low"
                sources.append(
                    {
                        "document_type": document_type,
                        "document_label": dict(DOCUMENT_TYPE_CHOICES).get(
                            document_type,
                            document_type,
                        ),
                        "value": value,
                        "confidence": confidence,
                        "confidence_class": confidence_class,
                        "source_snippet": field.get("source_snippet"),
                        "page_number": field.get("page_number"),
                    }
                )
            rows.append(
                {
                    "field_name": field_name,
                    "passed": field_result["passed"],
                    "sources": sources,
                    "failures": field_result.get("failures", []),
                }
            )
        return rows


class OnboardingStartView(LoginRequiredMixin, CreateView):
    """Create a shipment owned by the signed-in importer and start document intake."""

    model = Shipment
    form_class = ShipmentCreateForm
    template_name = "shipments/onboarding_start.html"

    def get_initial(self):
        initial = super().get_initial()
        profile = UserProfile.objects.filter(user=self.request.user).first()
        if profile is not None:
            initial["importer_name"] = profile.company_name
        return initial

    def form_valid(self, form):
        form.instance.created_by = self.request.user
        form.instance.workspace = active_workspace_for_request(self.request)
        return super().form_valid(form)

    def get_success_url(self):
        return reverse(
            "ui:onboarding_upload",
            kwargs={"shipment_id": self.object.pk},
        )


class OnboardingUploadView(LoginRequiredMixin, View):
    """Upload the four supported PDFs one slot at a time and show extraction status."""

    template_name = "shipments/onboarding_upload.html"

    def get_shipment(self):
        return get_object_or_404(
            shipments_for_request(self.request),
            pk=self.kwargs["shipment_id"],
        )

    def get(self, request, *args, **kwargs):
        shipment = self.get_shipment()
        return render(request, self.template_name, self._context(shipment))

    def post(self, request, *args, **kwargs):
        shipment = self.get_shipment()
        form = DocumentUploadForm(request.POST, request.FILES)
        if not form.is_valid():
            return render(
                request,
                self.template_name,
                self._context(shipment, submitted_form=form),
            )

        try:
            document = save_uploaded_document(
                shipment,
                form.cleaned_data["document_type"],
                form.cleaned_data["file"],
                uploaded_by=request.user,
            )
        except ExtractionError as exc:
            form.add_error("file", str(exc))
            return render(
                request,
                self.template_name,
                self._context(shipment, submitted_form=form),
            )

        extraction = document.extraction_runs.first()
        field_count = sum(
            1
            for field in extraction.fields.values()
            if isinstance(field, dict)
            and field.get("value") is not None
            and str(field.get("value")).strip()
        )
        if extraction.extractor_used == "manual" or field_count == 0:
            status = "Extraction failed—manual entry required."
        else:
            status = f"Extracted ({field_count} fields)."
        messages.success(
            request,
            f"Uploaded {document.original_filename}. {status}",
        )
        return redirect(
            "ui:onboarding_upload",
            shipment_id=shipment.pk,
        )

    def _context(self, shipment, submitted_form=None):
        latest_by_type = {}
        for document in shipment.documents.prefetch_related("extraction_runs").all():
            latest_by_type.setdefault(document.document_type, document)

        slots = []
        for document_type, label in EXTRACTABLE_DOCUMENT_TYPE_CHOICES:
            document = latest_by_type.get(document_type)
            extraction = document.extraction_runs.first() if document else None
            field_count = (
                sum(
                    1
                    for field in extraction.fields.values()
                    if isinstance(field, dict)
                    and field.get("value") is not None
                    and str(field.get("value")).strip()
                )
                if extraction is not None
                else 0
            )
            if extraction is None:
                extraction_status = None
            elif extraction.extractor_used == "manual" or field_count == 0:
                extraction_status = "Extraction failed—manual entry required."
            else:
                extraction_status = f"Extracted ({field_count} fields)."
            form = (
                submitted_form
                if submitted_form is not None
                and submitted_form.data.get("document_type") == document_type
                else DocumentUploadForm(initial={"document_type": document_type})
            )
            form.fields["file"].widget.attrs.update(
                {
                    "id": f"upload-{document_type}",
                    "accept": "application/pdf",
                }
            )
            slots.append(
                {
                    "document_type": document_type,
                    "label": label,
                    "document": document,
                    "extraction_status": extraction_status,
                    "form": form,
                }
            )

        return {
            "shipment": shipment,
            "slots": slots,
            "uploaded_count": len(latest_by_type),
            "total_count": len(EXTRACTABLE_DOCUMENT_TYPE_CHOICES),
            "submitted_form": submitted_form,
        }


class OnboardingCheckView(LoginRequiredMixin, View):
    """Run the existing checker and return the importer to the shipment evidence page."""

    def post(self, request, *args, **kwargs):
        shipment = get_object_or_404(
            shipments_for_request(request),
            pk=kwargs["shipment_id"],
        )
        is_first_check = not shipment.check_runs.exists()
        run_check_for_shipment(shipment)
        if is_first_check:
            messages.info(
                request,
                "This is your first check result. Each extracted value includes "
                "its source snippet and page number.",
            )
        return redirect("ui:shipment_detail", pk=shipment.pk)
