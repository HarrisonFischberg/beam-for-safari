# Beam for Safari

A Safari extension for macOS: right-click a video, choose **Beam to Apple TV**, and Safari's own AirPlay picker opens for that video. No servers, accounts or data collection.

## Build and install on macOS

Use Xcode with support for the checked-in `project.xcproj` format. The host inherits the project's macOS 27.2 deployment target. The extension target specifies 12.0, which does not establish support for the complete app on Monterey. Use Safari with Manifest V3 support and an AirPlay receiver on the same network.

1. Clone the repository and build the local development app.

   ```sh
   git clone https://github.com/HarrisonFischberg/beam-for-safari.git
   cd beam-for-safari
   xcodebuild -project Beam/Beam/Beam.xcodeproj -scheme Beam -configuration Debug -derivedDataPath build/DerivedData CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=YES CODE_SIGN_STYLE=Manual DEVELOPMENT_TEAM= build
   open build/DerivedData/Build/Products/Debug/Beam.app
   ```

2. For an ad hoc build, enable Safari's developer features in Settings → Advanced and select Develop → Allow Unsigned Extensions. You may need to repeat this after quitting Safari.
3. In Safari → Settings → Extensions, enable Beam for Safari. Grant website access for the site you want to test, then reload the page.
4. Right-click a playing video, choose **Beam to Apple TV**, then select your receiver. Some streaming players restrict direct AirPlay playback.

## Demo

*Screenshot or GIF coming soon showing the video context menu and the AirPlay picker.*

## Tests

With Node.js 24, run `node --test tests/*.test.js` from the repository root. No npm install is required. Use `bash fixtures/serve.sh` for manual Safari checks.
