# Fixtures

Hand-written responses in the shapes the Datadog API reference documents for
each endpoint. None were recorded from a real org, and they contain no real
data or credentials.

Responses read from a real org are in `../recordings`, sanitized. They cover
monitor search, one monitor and a metrics query, plus the empty answers for
incidents, SLOs and synthetic tests. The monitor and metrics fixtures here stay
because they hold cases that org did not have: mixed statuses, failing groups,
units and missing points. The README's "Not yet verified" list names what an
org needs before the other fixtures can be replaced.
