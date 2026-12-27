# Workflows

The manual menu and the optional model tool use the same image generation pipeline. These diagrams describe the current implementation. See [Architecture](./architecture.md) for component and data boundaries, including the internal endpoint limits.

## Manual and model-driven generation

Manual generation does not require tool enablement. Model-driven generation is enabled by default and can be disabled through Settings. Both routes require a prompt and an exact destination path.

```mermaid
flowchart TD
    Start["Generate an image"] --> Caller{"Who starts generation?"}
    Caller -->|User| Menu["Open /codex-imagegen"]
    Menu --> Action["Select Generate Image"]
    Action --> Input["Enter prompt and destination path"]
    Caller -->|Pi agent| Enabled{"Is toolEnabled true?"}
    Enabled -->|No| Unavailable["Tool unavailable"]
    Enabled -->|Yes, default| Tool["Call codex_imagegen<br/>prompt, path, optional<br/>transparentBackground"]
    Input --> Pipeline["Shared generation pipeline"]
    Tool --> Mode{"References supplied?"}
    Mode -->|No| Pipeline
    Mode -->|Yes| Check{"Uploads allowed and inputs valid?"}
    Check -->|No| Stop["Reject without HTTP"]
    Check -->|Yes| Edit["Include ordered inline images"]
    Edit --> Pipeline
    Pipeline --> Saved["Save image"]
    Saved --> Route{"Which route started it?"}
    Route -->|Manual| Message["Append result at conversation tail<br/>Do not start a model turn"]
    Route -->|Tool| Result["Return tool result<br/>Image, absolute path, and metadata"]
```

The command requires TUI mode and accepts no arguments. The enabled tool also works in headless modes. Manual preview resizing does not change the original image file.

## Request sequence

The extension loads the artifact code only when generation starts, then checks the destination before contacting the provider. After each asynchronous step, it checks whether the session and request still own the operation before continuing.

```mermaid
sequenceDiagram
    participant Caller as Menu or tool
    participant Extension as Extension
    participant Files as Filesystem
    participant Pi as Pi ModelRegistry
    participant API as ChatGPT endpoint

    Caller->>Extension: Prompt, path, background option, optional references
    Extension->>Extension: Check session, input, and busy state
    opt Tool edit
        Extension->>Extension: Check upload settings and reference mode
        Extension->>Extension: Load and validate selected local or recent images
    end
    Extension->>Extension: Load artifact code and recheck ownership
    Extension->>Files: Preflight path#59; create parent directories if needed
    Extension->>Pi: getProviderAuth("openai-codex")
    Pi-->>Extension: Resolved OAuth authentication
    Extension->>Extension: Recheck session and authentication compatibility
    alt Edit
        Extension->>API: POST /backend-api/codex/images/edits
    else Generation
        Extension->>API: POST /backend-api/codex/images/generations
    end
    alt Successful response with a valid image
        API-->>Extension: JSON containing one Base64 image
        Extension->>Extension: Validate format, byte size, and dimensions
        Extension->>Files: Write original image bytes
        Extension-->>Caller: Image, absolute path, and metadata
    else Request failure or invalid image
        Extension-->>Caller: Report error#59; no automatic retry
    end
```

The model is fixed to `gpt-image-2`, with size and quality set to `auto`. The extension does not generate filenames, adjust extensions, or convert image formats. Authentication waits are limited to 30 seconds within a five-minute total authentication/HTTP budget.

Preflight can create parent directories even if generation later fails. A filesystem write failure can leave a truncated or partially replaced file; image writes are not atomic and are not rolled back.

## Implementation references

[`codex-imagegen.ts`](../src/codex-imagegen.ts) owns the shared generation pipeline and result publication. [`menu.ts`](../src/menu.ts) owns manual generation, and [`image-client.ts`](../src/image-client.ts) owns HTTP requests and authentication checks.

See the [protocol contract](./protocol.md) for detailed failure and cancellation behavior, and the [verification guide](./verification.md) for remaining live checks.
