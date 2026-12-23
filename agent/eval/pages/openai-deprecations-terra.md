# Deprecations

When we deprecate a model, we give at least 60 days' notice before it is shut down. After the shutdown date, requests to the model return an error.

## 2026-12-22: GPT-6.1 Terra

On December 22, 2026 we notified developers that gpt-6.1-terra is deprecated and will be shut down on March 1, 2027.

| Shutdown date | Model | Recommended replacement |
| --- | --- | --- |
| 2027-03-01 | gpt-6.1-terra | gpt-6.2-sol |

Fine-tuned models based on gpt-6.1-terra will also stop working on the shutdown date.

## 2026-12-15: Self-serve fine-tuning API

The self-serve fine-tuning API was shut down on December 15, 2026. Existing fine-tuned models remain available for inference until their base model is shut down.
