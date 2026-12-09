# The Chat push: four objects. One Workspace Events subscription per Chat space (made by
# `opsbot-google ensure --source chat` and the listener, not here) delivers each new-message event
# to the topic through Chat's own push service account; the bot's listener pulls them from the
# subscription with its own grant.

resource "google_pubsub_topic" "chat" {
  project = var.project
  name    = var.topic
}

# Chat's event push service publishes as this fixed account (Workspace Events API, "Create a
# Google Workspace subscription": https://developers.google.com/workspace/events/guides/create-subscription).
resource "google_pubsub_topic_iam_member" "chat_publisher" {
  project = var.project
  topic   = google_pubsub_topic.chat.name
  role    = "roles/pubsub.publisher"
  member  = "serviceAccount:chat-api-push@system.gserviceaccount.com"
}

resource "google_pubsub_subscription" "chat" {
  project = var.project
  name    = var.subscription
  topic   = google_pubsub_topic.chat.id

  # An event carries a message's resource name, never its text; one not acknowledged in time is
  # redelivered, and a week of them is kept while the listener is down.
  ack_deadline_seconds       = 60
  message_retention_duration = "604800s"
  expiration_policy {
    ttl = "" # never expires for inactivity
  }
}

resource "google_pubsub_subscription_iam_member" "chat_subscriber" {
  project      = var.project
  subscription = google_pubsub_subscription.chat.name
  role         = "roles/pubsub.subscriber"
  member       = var.subscriber
}
