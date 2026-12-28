```json
{
  "title": "Template guide",
  "author": "",
  "site": "content-patterns--comments-as-a-word",
  "published": ""
}
```

A template is a text file that holds placeholders. When the template is rendered, each placeholder is replaced by a value, and the instructions between them decide which parts of the text are repeated or left out.

There are a few kinds of delimiters. The default ones are set up as follows:

- `{% ... %}` for [Statements](#control)
- `{# ... #}` for [Comments](#notes) not included in the rendered text
- `{{ ... }}` for [Expressions](#values) to print to the rendered text

## Variables

The program that renders the template passes in the variables. They can have attributes, which are read with a dot, and a variable that does not exist is printed as an empty string.

## Options

| Option | Comments |
| --- | --- |
| trim | Removes the first line break after an instruction |
| strict | Stops with an error when a variable does not exist |

## Filters

A filter changes a variable before it is printed. It is separated from the variable by a pipe, and several filters can be chained, so the output of one becomes the input of the next.