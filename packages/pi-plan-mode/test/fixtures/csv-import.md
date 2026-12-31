# CSV → JSON

## Goal

Keep the importer compatible with existing clients for one release.

## Changes

- Add a reader that accepts UTF-8 JSON input.
- Detect CSV from the file extension.
- Validate all records before the first write.
- Keep both import paths for one release.

## Rollback

- Stop at the first malformed row.
- Delete the staging file, not the source.
- Restore the last valid export.
- Check the previous import's record count.

## Verification

- Load the same fixture in CSV and JSON.
- Confirm that both formats yield the same records.
- Import a row with an invalid date.
- Check that no partial records were written.
- Try a file with two identical column headers.

## Assumptions

- Use only UTF-8 for both formats.
- The command-line flags will not change.