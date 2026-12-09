output "topic" {
  description = "streams.chat_push.topic"
  value       = google_pubsub_topic.chat.name
}

output "subscription" {
  description = "streams.chat_push.subscription"
  value       = google_pubsub_subscription.chat.name
}
