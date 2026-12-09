# HonkIO for Microsoft Entra ID (Bring Your Own Telephony)

This is a fork of Microsoft's `ExternalPhoneProvider-AzureFunction-Sample` that adds
**HonkIO** as a telephony provider. It lets Microsoft Entra ID send SMS sign-in codes
through your own HonkIO account (Canadian numbers, SMS only), from an Azure Function in
your own Azure subscription.

- Adapter: `javascript/src/functions/providers/honkio.js` (JavaScript runtime only).
- Setup profile: `setup/providers/honkio.json`. It is listed in `setup/providers/catalog.json`.
- Authentication: a HonkIO API key kept in your Key Vault as the secret `honkio-api-key`.
  Setup creates it as a disabled placeholder; you add and enable the value yourself.
- Voice is not supported and is refused without calling HonkIO.

Run setup against this repository:

```powershell
.\Setup-Epp.ps1 -SourceRepository 'somecorp-dev/honkio-entra'
```

Choose **HonkIO** as the provider and keep the JavaScript runtime.

Full instructions, pricing and support: https://honkio.ca/docs/sms/entra-id
