from django.db import models


class WorkspaceAccount(models.Model):
    slug = models.CharField(max_length=120, unique=True)
    plan = models.CharField(max_length=32, default="free")
    active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    def deactivate(self):
        self.active = False
        self.save(update_fields=["active"])
