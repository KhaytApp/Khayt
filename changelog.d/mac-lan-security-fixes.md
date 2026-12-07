### Security

- **Mac:** a payment recorded through an API token now names that token in the job's payment history. It no longer takes the name of a phone from an unchecked header.
- **Mac:** wrong guesses at an API token, a webhook signature, the printer webhook's token or the slicer key now count per IPv6 network (/64), as wrong PINs already did, so changing addresses no longer resets the count. The intake form's sessions and its waiting requests are capped.
- **Mac:** a large upload from a phone whose signature has twice failed is refused before its body is read, and a customer's estimate is refused at the start once their hourly allowance is spent.
- **Mac:** a storefront or carrier webhook with no secret set answers as a wrong signature, and a printer error is no longer passed to the phone word for word.
