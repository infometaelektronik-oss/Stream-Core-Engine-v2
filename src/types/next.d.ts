declare module 'next/server' {
  export class NextRequest extends Request {
    nextUrl: URL;
    constructor(input: RequestInfo | URL, init?: RequestInit);
  }
  export class NextResponse extends Response {
    static json(body: any, init?: ResponseInit): NextResponse;
    constructor(body?: BodyInit | null, init?: ResponseInit);
  }
}
