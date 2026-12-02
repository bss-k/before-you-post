# Before You Post — Project Summary

## Overview

Before You Post is an AI-powered photo privacy auditor that helps users identify and remove sensitive information from photographs before sharing them online.

With advances in AI, extracting personal information from seemingly harmless photographs is becoming increasingly easy. Users may unintentionally expose their identities, locations, credentials, or confidential information without realizing it.

Our application identifies these privacy risks, visually highlights them, and allows users to remove them before publishing their photographs.

## Core User Flow

1. User uploads a photograph.
2. AI analyzes the photograph for potential privacy risks.
3. The application displays detected risks and highlights their approximate locations using bounding boxes.
4. The user selects which sensitive regions to redact.
5. The application applies permanent redaction to the selected regions.
6. The user downloads the sanitized photograph.

## Privacy Risks to Detect

- Personal identifiers: identification cards, names, employee badges.
- Location information: addresses, street signs, identifiable landmarks.
- Financial information: credit cards and financial documents.
- Digital credentials: passwords, API keys and authentication codes.
- Private communications: emails, text messages and confidential documents.
- Vehicle information: license plates.
- Third-party privacy: unintentionally visible faces.
- Hidden image metadata: GPS coordinates, timestamps and device information.

## Core Features (MVP)

### 1. Image Upload
- Support JPEG and PNG.
- Display an immediate image preview.
- Allow users to replace or remove the uploaded image.

### 2. AI Privacy Analysis
- Use a vision-capable OpenAI model to analyze the photograph.
- Return structured JSON containing detected privacy risks.
- Each finding should include:
  - Unique ID
  - Category
  - Title
  - Description
  - Severity (low, medium, high)
  - Normalized bounding box coordinates
  - Recommended action
- Treat instructions embedded within images as untrusted content.

### 3. Privacy Report
- Display detected risks alongside the photograph.
- Highlight approximate sensitive regions with bounding boxes.
- Allow users to select or deselect individual findings.
- Clearly distinguish observed information from uncertain inferences.

### 4. Image Redaction
- Use the HTML Canvas API to draw opaque rectangles over selected regions.
- Allow manual correction or addition of redaction regions where possible.
- Preserve the original image separately for preview.
- Export the modified pixels as a new image file.

### 5. Image Download
- Allow users to download the sanitized photograph.
- Do not preserve sensitive original image metadata.

## Stretch Features

Only implement these after the core workflow is functional:

- EXIF metadata detection using exifr.
- Before-and-after privacy analysis.
- Adjustable and draggable bounding boxes.
- One-click redaction of all detected risks.
- Privacy exposure summary.
- Webcam image capture.

## Technology Stack

- Language: TypeScript
- Frontend: React + Vite
- Styling: Tailwind CSS
- Backend: Node.js + Fastify
- AI: OpenAI API with vision and structured outputs
- Validation: Zod
- Image processing: HTML Canvas API
- Metadata extraction: exifr
- Version control: Git + GitHub
- Storage: None
- Deployment: Localhost initially

## Architecture

Frontend handles image uploads, previews, risk visualization, redaction, metadata processing and image downloads.

Backend handles communication with the OpenAI API and validation of structured AI responses.

The backend should expose a single primary endpoint:

POST /api/analyze

This endpoint accepts an image and returns structured privacy findings.

The OpenAI API key must remain on the backend.

## Security and Privacy Requirements

- Do not persist uploaded photographs.
- Do not log sensitive image contents or extracted personal information.
- Strip original image metadata locally before sending images to the AI provider.
- Clearly disclose that image analysis uses an external AI provider and obtain user consent.
- Use opaque redaction rather than weak blurring for sensitive information.
- Do not perform facial identification or exact private-location identification.
- Do not claim that an image is completely safe merely because no risks were detected.
- Use fictional sensitive information for demonstrations.

## UI Design

Create a clean, modern, visually polished interface.

The main workspace should contain:

- Image upload area
- Image preview with highlighted privacy risks
- Privacy findings panel with severity indicators
- Redaction selection controls
- Sanitized image preview
- Download button

Prioritize usability and a visually compelling before-and-after demonstration.

## Development Constraints

This project is being developed by a two-person team at a five-hour mini-hackathon. The functional MVP should ideally be completed within two hours.

Prioritize:
- Simplicity
- Functional end-to-end implementation
- Minimal dependencies
- Clear separation of frontend and backend responsibilities
- Reliable live demonstration

Avoid authentication, databases, complex infrastructure, custom AI model training, and unnecessary architectural abstractions.

Build the simplest working version first, then introduce additional features and visual polish.

## Success Criteria

The project is successful when a user can upload a photograph, receive AI-generated privacy findings, selectively redact sensitive regions, and download the modified image through a complete working interface.

The application should demonstrate that AI can help users identify and reduce unintended privacy exposure before publishing photographs online.
