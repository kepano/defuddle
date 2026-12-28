```json
{
  "title": "Configuration language",
  "author": "",
  "site": "documentation-section-ids",
  "published": ""
}
```

This page describes how a configuration file is read. The parser splits the file into logical lines, drops what it does not need, and reports anything it cannot understand.

## 1.1. Line structure

A configuration file is divided into a number of logical lines. Each logical line holds one setting, written as a name, an equals sign and a value.

### 1.1.1. Comments

A comment starts with a hash character that is not part of a string, and ends at the end of the line. The parser ignores comments.

### 1.1.2. Blank lines

A line that contains only spaces and tabs is ignored, so blank lines can separate groups of settings.

## 1.2. Error handling

When a line cannot be parsed, the parser reports its number and stops. No setting from the file is applied, so a broken file never leaves the program half configured.

## 1.3. Tags

A tag groups settings that belong together. Write the tag in square brackets on its own line, above the settings it covers.