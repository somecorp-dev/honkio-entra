# HonkIO for Microsoft Entra ID (Bring Your Own Telephony)

This is HonkIO's fork of Microsoft's `ExternalPhoneProvider-AzureFunction-Sample`. It adds
**HonkIO** as a telephony provider, so Microsoft Entra ID can send SMS sign-in codes through
your own HonkIO account, from an Azure Function in your own Azure subscription.

Full guide, pricing and support: https://honkio.ca/docs/sms/entra-id

## Before you start

- **SMS only.** HonkIO has no voice. Point only the SMS channel at this Function. Don't point the
  voice channel at it: voice requests are refused without calling HonkIO.
- **Canadian mobile numbers only.** HonkIO refuses non-Canadian, non-mobile, opted-out and
  undeliverable numbers.
- **Use a live HonkIO API key** (it starts with `mk_live_`) that has the **Sign-in codes**
  product. A test key (`mk_test_`) only simulates sending: Entra ID gets a success response but
  no SMS goes out. The Function logs such replies with `providerStatus` `TEST_MODE` in
  Application Insights.
- Check the environment, tools and permissions in Microsoft's customer guide,
  [Set up SMS and voice with your own telephony provider by using APIs](docs/Set%20up%20SMS%20and%20voice%20with%20your%20own%20telephony%20provider%20by%20using%20APIs%20-%20BYOT.md#prerequisites).

## Pinned release

| Value | |
| --- | --- |
| Repository | `somecorp-dev/honkio-entra` |
| Commit (source the package was built and tested from) | `e80c0cce28f82485d5b487d22ecaa9cc7f3359eb` |
| Provider | `honkio` |
| Runtime | `javascript` |
| Release | [`epp-packages-3-1-javascript`](https://github.com/somecorp-dev/honkio-entra/releases/tag/epp-packages-3-1-javascript) (immutable) |
| Package | `https://github.com/somecorp-dev/honkio-entra/releases/download/epp-packages-3-1-javascript/released-package.zip` |
| Package SHA-256 | `005ee37a3715214043a812d7e91cb4e61085de595b322e3b6a13297898cbbcb6` |

## Download and run setup

Run this in PowerShell 7. It downloads `Setup-Epp.ps1` from the pinned commit, then runs it with
the pinned repository, commit, provider, runtime and package:

```powershell
$repository = 'somecorp-dev/honkio-entra'
$revision   = 'e80c0cce28f82485d5b487d22ecaa9cc7f3359eb'

Invoke-WebRequest `
    -Uri "https://raw.githubusercontent.com/$repository/$revision/setup/Setup-Epp.ps1" `
    -OutFile .\Setup-Epp.ps1

# Review the downloaded script before running it.
.\Setup-Epp.ps1 -SourceRepository $repository -SourceRef $revision `
    -Provider honkio -Language javascript `
    -PackagePath 'https://github.com/somecorp-dev/honkio-entra/releases/download/epp-packages-3-1-javascript/released-package.zip'
```

Setup asks you to choose the tenant, subscription, application, Azure region and hosting plan.

### Check the package

Setup doesn't compare checksums for a package given with `-PackagePath`, so check it yourself:

```powershell
Invoke-WebRequest `
    -Uri 'https://github.com/somecorp-dev/honkio-entra/releases/download/epp-packages-3-1-javascript/released-package.zip' `
    -OutFile .\released-package.zip
(Get-FileHash .\released-package.zip -Algorithm SHA256).Hash.ToLowerInvariant()
# Expected: 005ee37a3715214043a812d7e91cb4e61085de595b322e3b6a13297898cbbcb6
```

The release's `SHA256SUMS.txt` carries the same value. If you prefer, pass the checked local file
instead of the URL: `-PackagePath .\released-package.zip`.

## After setup

1. **Review and approve** the deployment plan, then save the deployment summary.
2. **Add your HonkIO API key.** Setup creates the Key Vault secret `honkio-api-key` as a disabled
   placeholder. Create a new version of that secret with your live key as the value, and make sure
   the new version is enabled. Never put the key in app settings, scripts or prompts.
3. **Validate.** An evaluation request confirms the Function accepts and decrypts requests from
   Microsoft Entra ID. It doesn't call HonkIO.
4. **Test live delivery** of SMS to a test user's Canadian mobile number, and confirm the code
   arrives on the phone.
5. **Turn on the SMS policy** in Microsoft Entra ID yourself, as described in
   [Step 4: Update the authentication method policy](docs/Set%20up%20SMS%20and%20voice%20with%20your%20own%20telephony%20provider%20by%20using%20APIs%20-%20BYOT.md#step-4-update-the-authentication-method-policy)
   and [Step 5: Test the integration](docs/Set%20up%20SMS%20and%20voice%20with%20your%20own%20telephony%20provider%20by%20using%20APIs%20-%20BYOT.md#step-5-test-the-integration).
   Configure the SMS channel only.

## What this fork changes

- Adapter: `javascript/src/functions/providers/honkio.js`, registered in
  `javascript/src/functions/providers/index.js` (JavaScript runtime only).
- Setup profile: `setup/providers/honkio.json`, listed in `setup/providers/catalog.json`. The
  Function waits up to 2000 ms for HonkIO.
- Authentication: API-key mode, with the key in your Key Vault as the secret `honkio-api-key`.

Only the JavaScript package is supported. The C# and Python releases are Microsoft's runtimes
without the HonkIO adapter and are marked as pre-releases.
