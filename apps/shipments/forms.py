from django import forms

from apps.documents.models import EXTRACTABLE_DOCUMENT_TYPE_CHOICES
from apps.shipments.models import Shipment


class ShipmentCreateForm(forms.ModelForm):
    class Meta:
        model = Shipment
        fields = ("reference", "importer_name")


class DocumentUploadForm(forms.Form):
    document_type = forms.ChoiceField(choices=EXTRACTABLE_DOCUMENT_TYPE_CHOICES)
    file = forms.FileField()

    def clean_file(self):
        uploaded_file = self.cleaned_data["file"]
        if not uploaded_file.name.lower().endswith(".pdf"):
            raise forms.ValidationError("PDF only files are accepted.")
        if uploaded_file.size < 1:
            raise forms.ValidationError("The PDF file is empty.")
        return uploaded_file
