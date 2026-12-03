resource "google_firestore_database" "main" {
  name                              = "(default)"
  location_id                       = var.firestore_location
  type                              = "FIRESTORE_NATIVE"
  delete_protection_state           = "DELETE_PROTECTION_ENABLED"
  deletion_policy                   = "ABANDON"
  point_in_time_recovery_enablement = "POINT_IN_TIME_RECOVERY_ENABLED"
  depends_on                        = [google_project_service.apis]
}

# Sign-in codes, daily quotas and per-IP sign-in counters expire automatically.
resource "google_firestore_field" "ttl" {
  for_each   = toset(["codes", "quotas", "ipquotas"])
  database   = google_firestore_database.main.name
  collection = each.value
  field      = "expireAt"
  ttl_config {}
  index_config {}
}

# Account page: an applicant's applications, newest first.
resource "google_firestore_index" "applications_by_user" {
  database   = google_firestore_database.main.name
  collection = "applications"
  fields {
    field_path = "userId"
    order      = "ASCENDING"
  }
  fields {
    field_path = "primary"
    order      = "ASCENDING"
  }
  fields {
    field_path = "updated"
    order      = "DESCENDING"
  }
}

# Backfill the current free allowance from an account's existing jobs.
resource "google_firestore_index" "applications_by_user_created" {
  database   = google_firestore_database.main.name
  collection = "applications"
  fields {
    field_path = "userId"
    order      = "ASCENDING"
  }
  fields {
    field_path = "primary"
    order      = "ASCENDING"
  }
  fields {
    field_path = "created"
    order      = "ASCENDING"
  }
}

# Website billing page: an account's credit purchases, newest first.
resource "google_firestore_index" "payments_by_user" {
  database   = google_firestore_database.main.name
  collection = "payments"
  fields {
    field_path = "userId"
    order      = "ASCENDING"
  }
  fields {
    field_path = "created"
    order      = "DESCENDING"
  }
}

# Removing a card: an account's months that have not been invoiced.
resource "google_firestore_index" "usage_open_by_user" {
  database   = google_firestore_database.main.name
  collection = "usage"
  fields {
    field_path = "userId"
    order      = "ASCENDING"
  }
  fields {
    field_path = "invoiced"
    order      = "ASCENDING"
  }
}

# Monthly close: usage for one month that has not been invoiced.
resource "google_firestore_index" "usage_by_month" {
  database   = google_firestore_database.main.name
  collection = "usage"
  fields {
    field_path = "month"
    order      = "ASCENDING"
  }
  fields {
    field_path = "invoiced"
    order      = "ASCENDING"
  }
}

# Only the API's service account (IAM, not rules) touches Firestore. Deny all
# client SDK access, which Firebase would otherwise expose.
resource "google_firebaserules_ruleset" "deny_all" {
  provider = google-beta
  project  = var.project_id
  source {
    files {
      name    = "firestore.rules"
      content = <<-RULES
        rules_version = '2';
        service cloud.firestore {
          match /databases/{database}/documents {
            match /{document=**} {
              allow read, write: if false;
            }
          }
        }
      RULES
    }
  }
  depends_on = [google_firestore_database.main, google_project_service.apis]
}

resource "google_firebaserules_release" "firestore" {
  provider     = google-beta
  project      = var.project_id
  name         = "cloud.firestore"
  ruleset_name = google_firebaserules_ruleset.deny_all.name
}
