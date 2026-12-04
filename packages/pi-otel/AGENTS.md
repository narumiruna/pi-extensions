# Pi OTel Guidelines

- Redact embedded base64 data URIs anywhere in stringified trace content before observations end because Langfuse's media scanner can reject data-URI-like substrings.
