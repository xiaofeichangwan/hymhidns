These are throwaway test fixtures only: a self-signed certificate for
`localhost`, valid 2 days, generated with openssl for the probe tests.
The private key is NOT a real secret — it only ever secures connections
to 127.0.0.1 inside the test run. Never use it anywhere else.
